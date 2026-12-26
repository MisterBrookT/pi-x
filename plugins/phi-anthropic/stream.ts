/**
 * Anthropic Messages streaming, ported from omp (@oh-my-pi/pi-ai)
 * `src/providers/anthropic.ts` (~4400 lines) down to the parts a pi extension
 * needs. Implemented directly against the Messages HTTP API — no @anthropic-ai/sdk
 * dependency, so this extension installs with zero npm packages.
 *
 * Behaviours ported from omp that pi 0.83.0 does NOT do:
 *   1. max_tokens clamped to 64k on OAuth requests (pi sends model.maxTokens raw)
 *   2. Cowork user-agent `claude-cli/2.1.322 (external, claude-desktop)`
 *   3. Cowork system identity ("You are a Claude agent, built on ... Agent SDK")
 *   4. Billing header + cch attestation as system[0]
 *   5. Tools prefixed with `_` instead of renamed to Read/Write/Bash/...
 *   6. Full X-Stainless-* header set, x-client-request-id, keep-alive
 */

import fs from "node:fs";

/** omp catalog rule: Fable/Mythos 5.1+ bind signed thinking to the exact prefix; send block_binding drop_block + beta. */
const prefixBound = (id: string) => /^claude-(fable|mythos)-5-([1-9]\d*)$/.test(id);
import {
	type AssistantMessage,
	type AssistantMessageEventStream,
	type Context,
	calculateCost,
	createAssistantMessageEventStream,
	getCurrentSystemPrompt,
	getCurrentTools,
	type Message,
	type Model,
	normalizeContext,
	type SimpleStreamOptions,
	type StopReason,
	type TextContent,
	type ThinkingContent,
	type Tool,
	type ToolCall,
} from "@earendil-works/pi-ai";
import { quiet } from "../shared/host-services.ts"; import { currentKey } from "../shared/provider-ids.ts";
import { classifyClaude, isFastModeUnsupported, isThinkingRefused } from "../shared/route-outcome.ts";
import { accountOrder, noteThinkingRetry, reportAnswer } from "../account/route-log.ts";
import { type Account, accounts } from "../account/accounts.ts";
import { readClaudeToken } from "./claude-auth.ts"; import { failureText, networkCause } from "./error-cause.ts";
import { convertMessages, dropThinking, repairOrphanedToolCalls, sanitizeSurrogates } from "./history.ts";
import {
	claudeCodeSystemInstruction,
	applyClaudeToolPrefix,
	buildBetaHeader,
	buildCoworkBetas,
	CLAUDE_CODE_MAX_OUTPUT_TOKENS,
	coworkHeaders,
	coworkUserAgent,
	createClaudeBillingHeader,
	generateClaudeCloakingUserId,
	stripClaudeToolPrefix,
	wrapFetchForCch,
} from "./fingerprint.ts";

const ANTHROPIC_VERSION = "2023-06-01";


function resolveAdaptiveEffort(modelId: string, level: string): string {
	if (level === "minimal") return "low";
	if (modelId === "claude-sonnet-4-6" && (level === "xhigh" || level === "max")) return "high";
	if (modelId === "claude-opus-4-6" && level === "xhigh") return "high";
	return level;
}

/**
 * Headers this provider owns. Model-level headers can add new keys but may not
 * override these, or the Cowork fingerprint breaks. Ported from omp's
 * `enforcedHeaderKeys` (anthropic.ts ~line 535).
 */
const ENFORCED_HEADER_KEYS = new Set(
	[
		...Object.keys(coworkHeaders),
		"Accept",
		"Accept-Encoding",
		"Connection",
		"Content-Type",
		"anthropic-version",
		"anthropic-dangerous-direct-browser-access",
		"anthropic-beta",
		"User-Agent",
		"x-app",
		"Authorization",
		"X-Api-Key",
		"x-client-request-id",
	].map((k) => k.toLowerCase()),
);

function isOAuthToken(apiKey: string): boolean {
	return apiKey.includes("sk-ant-oat");
}

function convertTools(tools: Tool[], isOAuth: boolean, cacheEnabled: boolean): unknown[] {
	return tools.map((tool, idx) => {
		const schema = (tool.parameters ?? {}) as any;
		const entry: any = {
			name: isOAuth ? applyClaudeToolPrefix(tool.name) : tool.name,
			description: tool.description,
			input_schema: {
				type: "object",
				properties: schema.properties ?? {},
				required: schema.required ?? [],
			},
		};
		// Cache the tool block: it is stable across a session.
		if (cacheEnabled && idx === tools.length - 1) entry.cache_control = { type: "ephemeral" };
		return entry;
	});
}

function mapStopReason(reason: string | null | undefined): StopReason {
	switch (reason) {
		case "end_turn":
		case "pause_turn":
		case "stop_sequence":
			return "stop";
		case "max_tokens":
			return "length";
		case "tool_use":
			return "toolUse";
		default:
			return "error";
	}
}

function firstUserText(messages: Message[]): string {
	for (const msg of messages) {
		if (msg.role !== "user") continue;
		if (typeof msg.content === "string") return msg.content;
		const text = (msg.content as TextContent[]).find((c) => c.type === "text");
		if (text?.text) return text.text;
	}
	return "";
}

/** Pi's <docs> section (paths to Pi's own documentation). */
const PI_DOCS_SECTION = /<docs>[\s\S]*?<\/docs>\n*/;

/**
 * The caller prompt as sent on OAuth (layout E, brook's choice 2026-11-01): Pi's full prompt, its own identity line
 * included, minus only <docs>. It follows the billing and Claude Code identity blocks.
 *
 * Measured live 2026-11-01 (full live Phi prompt, account acme-me, real tool turns, fast off, no retries):
 *   CC identity block + prompt unchanged                    -> 400 "Third-party apps now draw from extra usage"
 *   CC identity block + prompt minus Pi identity line       -> 400
 *   CC identity block + prompt minus identity and <docs>    -> 200 (layout D, a001136)
 *   CC identity block + prompt minus <docs> (this, E)        -> 200
 *   no CC identity block + prompt minus <docs> (H)          -> 200 x3 (not used)
 * Observed results, not a statement of Anthropic's rules. Pi's docs paths stay in its README (phi#284 removed the unused pi_docs tool).
 * OAuth only: API-key Anthropic and every other provider (GPT etc.) get Pi's full prompt, docs included.
 */
export function oauthSystemPrompt(prompt: string): string {
	return prompt.replace(PI_DOCS_SECTION, "").trim();
}

/**
 * System blocks.
 *   API key: the caller prompt, verbatim.
 *   OAuth:   [0] billing header (carries the cch placeholder patched on the wire), [1] Claude Code identity,
 *            [2] oauthSystemPrompt.
 */
function buildSystemBlocks(context: Context, isOAuth: boolean, cacheEnabled: boolean): unknown[] | undefined {
	const userPrompt = context.systemPrompt ? sanitizeSurrogates(context.systemPrompt) : undefined;

	if (!isOAuth) {
		return userPrompt
			? [{ type: "text", text: userPrompt, ...(cacheEnabled ? { cache_control: { type: "ephemeral" } } : {}) }]
			: undefined;
	}

	const blocks: any[] = [
		{ type: "text", text: createClaudeBillingHeader(firstUserText(context.messages)) },
		{ type: "text", text: claudeCodeSystemInstruction },
	];
	const own = userPrompt ? oauthSystemPrompt(userPrompt) : "";
	if (own) blocks.push({ type: "text", text: own });
	if (cacheEnabled) blocks[blocks.length - 1].cache_control = { type: "ephemeral" };
	return blocks;
}

const THINKING_BUDGETS: Record<string, number> = {
	minimal: 1024,
	low: 4096,
	medium: 10240,
	high: 20480,
	xhigh: 32768,
	max: 49152,
};

/** SSE line reader over the fetch body stream. */
async function* iterateSse(
	body: ReadableStream<Uint8Array>,
): AsyncGenerator<{ event: string; data: any }> {
	const reader = body.getReader();
	const decoder = new TextDecoder();
	let buffer = "";
	let eventName = "";

	while (true) {
		const { done, value } = await reader.read();
		if (done) break;
		buffer += decoder.decode(value, { stream: true });

		while (true) {
			const idx = buffer.indexOf("\n");
			if (idx < 0) break;
			const line = buffer.slice(0, idx).replace(/\r$/, "");
			buffer = buffer.slice(idx + 1);

			if (line === "") {
				eventName = "";
				continue;
			}
			if (line.startsWith("event:")) {
				eventName = line.slice(6).trim();
				continue;
			}
			if (line.startsWith("data:")) {
				const raw = line.slice(5).trim();
				if (!raw || raw === "[DONE]") continue;
				try {
					yield { event: eventName, data: JSON.parse(raw) };
				} catch {
					// Ignore malformed keep-alive fragments.
				}
			}
		}
	}
}

interface PhiAnthropicStreamConfig extends Partial<Pick<ReturnType<typeof import("../fast-mode/host.ts").host>, "fastModeActiveFor" | "recordFastModeFallback">> {
	/** Extra anthropic-beta values to advertise. */
	extraBetas?: string[];
	/** Override the Cowork user-agent (debugging only). */
	userAgent?: string;
	/** Emit the resolved request headers/body to stderr. */
	debug?: boolean;
}

/** Pi calls one handler as both stream (full API options) and streamSimple: tool_choice is copied through as given. */
type PhiStreamOptions = Omit<SimpleStreamOptions, "toolChoice"> & { toolChoice?: unknown };

export function createPhiAnthropicStream(config: PhiAnthropicStreamConfig = {}) {
	return function streamPhiAnthropic(
		model: Model<any>,
		context: Context,
		options?: PhiStreamOptions,
	): AssistantMessageEventStream {
		const stream = createAssistantMessageEventStream();
		// Pi 0.86 stores instructions and tool deltas in system messages. This
		// transport has no in-place delta protocol, so replay them into a complete
		// request checkpoint. Keep legacy Context callers (including the smoke CLI)
		// working by treating their top-level fields as the initial system message.
		const { messages } = normalizeContext(context);
		context = {
			systemPrompt: getCurrentSystemPrompt(messages),
			tools: getCurrentTools(messages),
			messages: messages.filter(message => message.role !== "system"),
		};

		// The body catches everything and reports it on the stream.
		void quiet(async () => {
			const output: AssistantMessage = {
				role: "assistant",
				content: [],
				api: model.api,
				provider: model.provider,
				model: model.id,
				usage: {
					input: 0,
					output: 0,
					cacheRead: 0,
					cacheWrite: 0,
					totalTokens: 0,
					cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
				},
				stopReason: "pending",
				timestamp: Date.now(),
			};

			try {
				const apiKey = options?.apiKey ?? "";
				const oauth = isOAuthToken(apiKey);
				const hasTools = !!context.tools?.length;
				const thinkingRequested = !!(options?.reasoning && model.reasoning);

				// ---- headers (omp buildAnthropicHeaders, OAuth branch) ----
				const wantsFast = config.fastModeActiveFor?.(model) ?? false;
				const extraBetas = [...(config.extraBetas ?? [])];
				if (wantsFast) extraBetas.push("fast-mode-2026-02-01");
				if (thinkingRequested && prefixBound(model.id)) {
					extraBetas.push("thinking-binding-controls-2026-08-01");
				}
				const betaHeader = buildBetaHeader(
					oauth ? buildCoworkBetas(hasTools || thinkingRequested, thinkingRequested) : [],
					extraBetas,
				);

				const headers: Record<string, string> = oauth
					? {
							Accept: "application/json",
							"Content-Type": "application/json",
							"User-Agent": config.userAgent ?? coworkUserAgent,
							...coworkHeaders,
							...(betaHeader ? { "anthropic-beta": betaHeader } : {}),
							"anthropic-dangerous-direct-browser-access": "true",
							"anthropic-version": ANTHROPIC_VERSION,
							Authorization: `Bearer ${apiKey}`,
							"x-app": "cli",
							...(options?.sessionId ? { "X-Claude-Code-Session-Id": options.sessionId } : {}),
							Connection: "keep-alive",
							"Accept-Encoding": "gzip, deflate, br, zstd",
						}
					: {
							Accept: "text/event-stream",
							"Content-Type": "application/json",
							"anthropic-version": ANTHROPIC_VERSION,
							"anthropic-dangerous-direct-browser-access": "true",
							...(betaHeader ? { "anthropic-beta": betaHeader } : {}),
							"X-Api-Key": apiKey,
						};

				// Model-level headers may add new keys but must never clobber the
				// fingerprint. omp calls these "enforced" keys and strips them from
				// caller-supplied headers (anthropic.ts: enforcedHeaderKeys).
				for (const source of [model.headers ?? {}, options?.headers ?? {}]) {
					for (const [k, v] of Object.entries(source)) {
						if (ENFORCED_HEADER_KEYS.has(k.toLowerCase())) continue;
						if (v === null) delete headers[k];
						else headers[k] = String(v);
					}
				}

				// ---- max_tokens: omp clamps OAuth to 64k; pi does not ----
				const modelMaxTokens = model.maxTokens ?? CLAUDE_CODE_MAX_OUTPUT_TOKENS;
				const ceiling = oauth
					? Math.min(CLAUDE_CODE_MAX_OUTPUT_TOKENS, modelMaxTokens)
					: modelMaxTokens;
				const maxTokens = Math.min(ceiling, options?.maxTokens ?? modelMaxTokens);

				// Repair interrupted/reloaded tool flows before serializing. Anthropic
				// requires every tool_use to be followed immediately by tool_result.
				const normalizedContext = { ...context, messages: repairOrphanedToolCalls(context.messages) };
				// History goes out as recorded; the caller prompt is a system block (buildSystemBlocks).
				const outboundMessages = normalizedContext.messages;
				const cacheEnabled = options?.cacheRetention !== "none";

				let body: Record<string, unknown> = {
					model: model.id,
					messages: convertMessages(outboundMessages, model, oauth, cacheEnabled),
				};

				const systemBlocks = buildSystemBlocks(normalizedContext, oauth, cacheEnabled);
				if (systemBlocks) body.system = systemBlocks;
				if (hasTools) {
					body.tools = convertTools(context.tools!, oauth, cacheEnabled);
					if (options?.toolChoice) body.tool_choice = { type: options.toolChoice };
				}

				if (oauth) {
					body.metadata = { user_id: generateClaudeCloakingUserId() };
				}

				body.max_tokens = maxTokens;

				if (thinkingRequested) {
					const level = options!.reasoning as string;
					if (model.compat && "forceAdaptiveThinking" in model.compat && model.compat.forceAdaptiveThinking) {
						body.thinking = {
							type: "adaptive",
							...(prefixBound(model.id)
								? { block_binding: { prefix_mismatch_behavior: "drop_block" } }
								: {}),
						};
						body.output_config = { effort: resolveAdaptiveEffort(model.id, level) };
					} else {
						const custom = (options?.thinkingBudgets as any)?.[level];
						const budget = custom ?? THINKING_BUDGETS[level] ?? 10240;
						body.thinking = {
							type: "enabled",
							budget_tokens: Math.max(1, Math.min(budget, maxTokens - 1)),
						};
					}
				}

				body.stream = true;
				if (wantsFast) body.speed = "fast";
				const replacedBody = await options?.onPayload?.(body, model);
				if (replacedBody !== undefined) body = replacedBody as Record<string, unknown>;

				const baseUrl = (model.baseUrl ?? "https://api.anthropic.com").replace(/\/+$/, "");
				const url = `${baseUrl}/v1/messages${oauth ? "?beta=true" : ""}`;
				let serialized = JSON.stringify(body);

				if (config.debug) {
					const redacted = { ...headers, Authorization: "Bearer ***", "X-Api-Key": "***" };
					process.stderr.write(
						`[phi-anthropic] POST ${url}\nheaders=${JSON.stringify(redacted, null, 2)}\nmax_tokens=${maxTokens} oauth=${oauth} betas=${betaHeader}\n`,
					);
					// Full body dump for diffing against a known-good request.
					// Credentials live in headers, not the body, so this is safe.
					if (process.env.PHI_ANTHROPIC_DUMP_BODY) {
						fs.writeFileSync(process.env.PHI_ANTHROPIC_DUMP_BODY, serialized);
						process.stderr.write(
							`[phi-anthropic] body -> ${process.env.PHI_ANTHROPIC_DUMP_BODY} (${serialized.length} bytes, ${(body.tools as unknown[])?.length ?? 0} tools)\n`,
						);
					}
				}

				// cch attestation is patched into the body bytes on the way out.
				const doFetch = oauth
					? wrapFetchForCch((options?.fetch as typeof fetch) ?? fetch)
					: ((options?.fetch as typeof fetch) ?? fetch);

				// Send to one account. Each profile is its own Claude Code login; swap only the bearer token.
				const send = async (acc: Account) => {
					const h = { ...headers };
					// Every account sends its own login, never the token the request came in with: that one belongs to
					// whichever account was read first. A login that cannot be read is this account's failure, not the
					// request's: the next account is tried.
					if (oauth) h.Authorization = `Bearer ${await readClaudeToken(acc.configDir ?? "").catch(e => { throw Object.assign(e instanceof Error ? e : new Error(String(e)), { phiToken: true }); })}`;
					const res = await doFetch(url, { method: "POST", headers: h, body: serialized, signal: options?.signal });
					// Claude Code rotates the login token (and revokes the old one) when any `claude` run
					// refreshes it. A token read moments earlier then gets 401: re-read it once and retry.
					if (res.status !== 401 || !oauth || options?.signal?.aborted) return res;
					const fresh = await readClaudeToken(acc.configDir ?? "").catch(() => undefined);
					if (!fresh || h.Authorization === `Bearer ${fresh}`) return res;
					await res.body?.cancel().catch(() => undefined);
					h.Authorization = `Bearer ${fresh}`;
					return doFetch(url, { method: "POST", headers: h, body: serialized, signal: options?.signal });
				};
				// The account layer: which accounts, in which order, is decided outside this file (account/route-log.ts
				// accountOrder), the same for Auto and a picked model. This file only sends and reports the answer.
				const modelKey = currentKey(`${model.provider}/${model.id}`);
				const known = new Map(accounts("claude").map(a => [a.id, a]));
				const order = [...new Set(accountOrder(modelKey, "claude", options?.sessionId))].flatMap(id => known.get(id) ?? []);
				const unavailable = "pi-anthropic: no Claude account ready (see /account)";
				if (!order.length) throw new Error(unavailable);
				// The account that gave the answer. The fast-mode retry goes back to it: a retry is not a new attempt,
				// and spending a second account on it emptied a one-account stage ("this stage's accounts are used up").
				let answered: Account | undefined;
				const told = (account: Account, res: Response, text: string) => {
					const outcome = classifyClaude(res.status, text, res.headers, { oauth, fast: wantsFast && !!body.speed });
					// A fast-mode rejection (incl. the fast-only 429) says nothing about the account.
					if (outcome.kind !== "fast") reportAnswer(modelKey, "claude", options?.sessionId, account.id, outcome, { status: res.status, requestId: res.headers.get("request-id") ?? res.headers.get("x-request-id") });
					return outcome;
				};
				const sendAll = async () => {
					if (answered) { const res = await send(answered); if (!options?.signal?.aborted) told(answered, res, res.ok ? "" : await res.clone().text().catch(() => "")); return res; }
					let last: Response | undefined, unread: unknown;
					for (const account of order) {
						options?.signal?.throwIfAborted();
						if (last) await last.body?.cancel().catch(() => undefined);
						let res: Response;
						try { res = await send(account); }
						catch (e) {
							if (!(e as { phiToken?: boolean })?.phiToken || options?.signal?.aborted) throw e;
							// A login that could not be renewed because the network failed is no fault of the account.
							if (!networkCause(e)) reportAnswer(modelKey, "claude", options?.sessionId, account.id, { kind: "auth", scope: "account", reason: "token" });
							unread = e;
							continue;
						}
						last = res; answered = account;
						if (!res.ok && options?.signal?.aborted) return res;
						const outcome = told(account, res, res.ok ? "" : await res.clone().text().catch(() => ""));
						// Only a limit or a refused login moves to the next account. Everything else is the answer.
						if (outcome.kind !== "limit" && outcome.kind !== "auth") return res;
					}
					if (last) return last;
					throw unread ?? new Error(unavailable);
				};
				let response = await sendAll();
				await options?.onResponse?.({ status: response.status, headers: Object.fromEntries(response.headers.entries()) }, model);

				const initialError = !response.ok ? await response.clone().text().catch(() => "") : "";
				if (!response.ok && wantsFast && isFastModeUnsupported(response.status, initialError) && !options?.signal?.aborted) {
					// Match OMP's user-visible behavior only for classified fast-mode
					// rejection; unrelated 400/429 responses must not be duplicated.
					await response.body?.cancel().catch(() => undefined);
					delete body.speed;
					serialized = JSON.stringify(body);
					const fastBeta = "fast-mode-2026-02-01";
					const normalBetas = headers["anthropic-beta"]
						?.split(",")
						.map((value) => value.trim())
						.filter((value) => value && value !== fastBeta)
						.join(",");
					if (normalBetas) headers["anthropic-beta"] = normalBetas;
					else delete headers["anthropic-beta"];
					// Same account order as the first try: the plain headers carry only the default login.
					response = await sendAll();
					await options?.onResponse?.({ status: response.status, headers: Object.fromEntries(response.headers.entries()) }, model);
					if (response.ok) config.recordFastModeFallback?.(model);
				}
				// A refused signature would fail every later turn of the session too: send once more without the thinking.
				const plain = response.status === 400 && !options?.signal?.aborted && isThinkingRefused(await response.clone().text().catch(() => ""))
					&& dropThinking(body.messages as Parameters<typeof dropThinking>[0]);
				if (plain) {
					await response.body?.cancel().catch(() => undefined);
					body.messages = plain;
					serialized = JSON.stringify(body);
					response = await sendAll();
					noteThinkingRetry(modelKey, answered?.id, options?.sessionId, response.status);
					await options?.onResponse?.({ status: response.status, headers: Object.fromEntries(response.headers.entries()) }, model);
				}

				if (!response.ok || !response.body) {
					const errText = await response.text().catch(() => "");
					// Pi retries raw 429s before role/Auto settlement. The account layer already logged the reset.
					if (classifyClaude(response.status, errText, response.headers, { oauth }).kind === "limit") throw new Error(unavailable);
					throw new Error(`Anthropic API error ${response.status}: ${errText}`);
				}

				stream.push({ type: "start", partial: output });

				type Block = (ThinkingContent | TextContent | (ToolCall & { partialJson: string })) & {
					index: number;
				};
				const blocks = output.content as unknown as Block[];

				for await (const { data: event } of iterateSse(response.body)) {
					if (event.type === "message_start") {
						const usage = event.message?.usage ?? {};
						output.usage.input = usage.input_tokens || 0;
						output.usage.output = usage.output_tokens || 0;
						output.usage.cacheRead = usage.cache_read_input_tokens || 0;
						output.usage.cacheWrite = usage.cache_creation_input_tokens || 0;
						output.usage.totalTokens =
							output.usage.input +
							output.usage.output +
							output.usage.cacheRead +
							output.usage.cacheWrite;
						calculateCost(model, output.usage);
					} else if (event.type === "content_block_start") {
						const cb = event.content_block;
						if (cb.type === "text") {
							output.content.push({ type: "text", text: "", index: event.index } as any);
							stream.push({
								type: "text_start",
								contentIndex: output.content.length - 1,
								partial: output,
							});
						} else if (cb.type === "thinking" || cb.type === "redacted_thinking") {
							output.content.push({
								type: "thinking",
								thinking: cb.type === "redacted_thinking" ? "[Reasoning redacted]" : "",
								thinkingSignature: cb.type === "redacted_thinking" ? cb.data : "",
								redacted: cb.type === "redacted_thinking" ? true : undefined,
								index: event.index,
							} as any);
							stream.push({
								type: "thinking_start",
								contentIndex: output.content.length - 1,
								partial: output,
							});
						} else if (cb.type === "tool_use") {
							output.content.push({
								type: "toolCall",
								id: cb.id,
								// Strip the `_` prefix omp added on the way out.
								name: oauth ? stripClaudeToolPrefix(cb.name) : cb.name,
								arguments: {},
								partialJson: "",
								index: event.index,
							} as any);
							stream.push({
								type: "toolcall_start",
								contentIndex: output.content.length - 1,
								partial: output,
							});
						}
					} else if (event.type === "content_block_delta") {
						const index = blocks.findIndex((b) => b.index === event.index);
						const block = blocks[index];
						if (!block) continue;
						const delta = event.delta;

						if (delta.type === "text_delta" && block.type === "text") {
							block.text += delta.text;
							stream.push({
								type: "text_delta",
								contentIndex: index,
								delta: delta.text,
								partial: output,
							});
						} else if (delta.type === "thinking_delta" && block.type === "thinking") {
							block.thinking += delta.thinking;
							stream.push({
								type: "thinking_delta",
								contentIndex: index,
								delta: delta.thinking,
								partial: output,
							});
						} else if (delta.type === "signature_delta" && block.type === "thinking") {
							block.thinkingSignature = (block.thinkingSignature ?? "") + delta.signature;
						} else if (delta.type === "input_json_delta" && block.type === "toolCall") {
							(block as any).partialJson += delta.partial_json;
							stream.push({
								type: "toolcall_delta",
								contentIndex: index,
								delta: delta.partial_json,
								partial: output,
							});
						}
					} else if (event.type === "content_block_stop") {
						const index = blocks.findIndex((b) => b.index === event.index);
						const block = blocks[index];
						if (!block) continue;

						if (block.type === "text") {
							stream.push({
								type: "text_end",
								contentIndex: index,
								content: block.text,
								partial: output,
							});
						} else if (block.type === "thinking") {
							stream.push({
								type: "thinking_end",
								contentIndex: index,
								content: block.thinking,
								partial: output,
							});
						} else if (block.type === "toolCall") {
							const raw = (block as any).partialJson;
							try {
								block.arguments = raw ? JSON.parse(raw) : {};
							} catch {
								block.arguments = {};
							}
							delete (block as any).partialJson;
							stream.push({
								type: "toolcall_end",
								contentIndex: index,
								toolCall: block as ToolCall,
								partial: output,
							});
						}
					} else if (event.type === "message_delta") {
						if (event.delta?.stop_reason) {
							output.stopReason = mapStopReason(event.delta.stop_reason);
							if (output.stopReason === "error") {
								output.errorMessage = event.delta.stop_reason === "refusal"
									? "Anthropic refused this request (stop_reason: refusal). No further reason was provided."
									: `Unrecognized Anthropic stop_reason: ${event.delta.stop_reason}`;
							}
						}
						if (event.usage) {
							for (const [field, wire] of [["input", "input_tokens"], ["cacheRead", "cache_read_input_tokens"], ["cacheWrite", "cache_creation_input_tokens"]] as const) {
								const value = event.usage[wire];
								if (typeof value === "number" && Number.isFinite(value) && value >= 0) output.usage[field] = Math.max(output.usage[field], value);
							}
							if (event.usage.output_tokens) output.usage.output = event.usage.output_tokens;
							output.usage.totalTokens =
								output.usage.input +
								output.usage.output +
								output.usage.cacheRead +
								output.usage.cacheWrite;
							calculateCost(model, output.usage);
						}
					} else if (event.type === "error") {
						throw new Error(event.error?.message ?? "Anthropic stream error");
					}
				}

				for (const block of blocks) delete (block as any).index;

				if (output.stopReason === "pending") {
					throw new Error("Provider stream ended without a stop reason");
				}
				// pi's stream contract (docs/custom-provider.md) requires BOTH guards.
				// mapStopReason() returns "error" for any stop_reason Anthropic adds
				// that we don't recognise; without this, such a turn would be pushed
				// as a successful `done` event and the agent would act on a failed
				// response. Also what makes `reason` below provably a done-reason.
				if (output.stopReason === "error" || output.stopReason === "aborted") {
					throw new Error(output.errorMessage || "An unknown error occurred");
				}

				stream.push({ type: "done", reason: output.stopReason, message: output });
				stream.end();
			} catch (error) {
				output.stopReason = options?.signal?.aborted ? "aborted" : "error";
				output.errorMessage = failureText(error, model, options?.signal?.aborted);
				stream.push({ type: "error", reason: output.stopReason, error: output });
				stream.end();
			}
		});

		return stream;
	};
}
