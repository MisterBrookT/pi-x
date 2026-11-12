/**
 * pix-anthropic — Anthropic provider for pi, ported from omp (oh-my-pi).
 *
 * PORTED CODE. The Anthropic logic here is derived from omp
 * (@oh-my-pi/pi-coding-agent, @oh-my-pi/pi-ai) v17.4.2 — MIT, (c) Mario Zechner,
 * Can Bölük, Stencil Labs, Inc. See THIRD_PARTY_NOTICES.md.
 *
 * Reads Claude Code's existing subscription credential for each request, without
 * refreshing or storing it in Pi. The built-in anthropic provider is unchanged.
 * Set PIX_ANTHROPIC_API_KEY to use API credits instead.
 *
 * WHY THIS EXISTS
 * omp ships raw .ts under node_modules and targets bun, so a pi extension
 * cannot import it (Node: "Stripping types is currently unsupported for files
 * under node_modules"). Its Anthropic logic is therefore ported here in pure
 * Node-compatible TypeScript, including a BigInt XXH64 that replaces bun's
 * native Bun.hash.xxHash64 (verified 836/836 against bun — see compare-bun.ts).
 *
 * DIVERGENCES FROM pi 0.83.0's BUILT-IN ANTHROPIC PROVIDER
 *   token URL      api.anthropic.com/v1/oauth/token   (pi: platform.claude.com)
 *   user-agent     claude-cli/2.1.280 (external, claude-desktop)  (pi: claude-cli/2.1.75)
 *   identity       "You are a Claude agent...Agent SDK"  (pi: "You are Claude Code...")
 *   max_tokens     clamped to 64k on OAuth              (pi: sends model.maxTokens)
 *   tool names     prefixed `_`                         (pi: renamed to Read/Write/Bash)
 *   extras         billing header + cch attestation, X-Stainless-*, bootstrap identity
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerHubPlugin } from "../core/hub-plugin.ts";
import { pollAccountUsage } from "./account-usage.ts";
import { accountsHub, accountsRelayAllowed } from "./accounts-hub.ts";
import { claudeAuth } from "./claude-auth.ts";
import { createPixAnthropicStream } from "./stream.ts";

const PROVIDER_ID = "pix-anthropic";
// Account usage moves slowly and the endpoint is rate limited: refresh every 5 minutes.
const USAGE_POLL_MS = 5 * 60_000;
const BASE_URL = "https://api.anthropic.com";

type ModelSpec = {
	id: string;
	name: string;
	contextWindow: number;
	maxTokens: number;
	cost: { input: number; output: number; cacheRead: number; cacheWrite: number };
	compat?: Record<string, unknown>;
};

/**
 * Catalog tracks OMP's current Anthropic model set needed by Pix, so
 * `/model pix-anthropic/<id>` offers the same set you already have.
 * `maxTokens` stays at the true model ceiling — the OAuth 64k clamp is applied
 * per-request in stream.ts, exactly as omp does it, so API-key users keep the
 * full ceiling.
 */
const MODELS: ModelSpec[] = [
	{
		id: "claude-fable-5-2",
		name: "Claude Fable 5.2 (pix)",
		contextWindow: 1000000,
		maxTokens: 128000,
		cost: { input: 8, output: 40, cacheRead: 0.2, cacheWrite: 10 },
		compat: { forceAdaptiveThinking: true, supportsTemperature: false, supportsStrictTools: true },
	},
	{
		id: "claude-fable-5-1",
		name: "Claude Fable 5.1 (pix)",
		contextWindow: 1000000,
		maxTokens: 128000,
		cost: { input: 10, output: 50, cacheRead: 1, cacheWrite: 12.5 },
		compat: { forceAdaptiveThinking: true, supportsTemperature: false, supportsStrictTools: true },
	},
	{
		id: "claude-fable-5",
		name: "Claude Fable 5 (pix)",
		contextWindow: 1000000,
		maxTokens: 128000,
		cost: { input: 10, output: 50, cacheRead: 1, cacheWrite: 12.5 },
		compat: { forceAdaptiveThinking: true, supportsTemperature: false, supportsStrictTools: true },
	},
	{
		id: "claude-mythos-5",
		name: "Claude Mythos 5 (pix)",
		contextWindow: 1000000,
		maxTokens: 128000,
		cost: { input: 10, output: 50, cacheRead: 1, cacheWrite: 12.5 },
		compat: { forceAdaptiveThinking: true, supportsTemperature: false, supportsStrictTools: true },
	},
	{
		id: "claude-opus-5-5",
		name: "Claude Opus 5.5 (pix)",
		contextWindow: 1000000,
		maxTokens: 128000,
		cost: { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
		compat: { forceAdaptiveThinking: true, supportsTemperature: false, supportsStrictTools: true },
	},
	{
		id: "claude-opus-5",
		name: "Claude Opus 5 (pix)",
		contextWindow: 1000000,
		maxTokens: 128000,
		cost: { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
		compat: { forceAdaptiveThinking: true, supportsTemperature: false, supportsStrictTools: true },
	},
	{
		id: "claude-opus-4-8",
		name: "Claude Opus 4.8 (pix)",
		contextWindow: 1000000,
		maxTokens: 128000,
		cost: { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
		compat: { forceAdaptiveThinking: true, supportsTemperature: false, supportsStrictTools: true },
	},
	{
		id: "claude-opus-4-7",
		name: "Claude Opus 4.7 (pix)",
		contextWindow: 1000000,
		maxTokens: 128000,
		cost: { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
		compat: { forceAdaptiveThinking: true, supportsTemperature: false, supportsStrictTools: true },
	},
	{
		id: "claude-opus-4-6",
		name: "Claude Opus 4.6 (pix)",
		contextWindow: 1000000,
		maxTokens: 128000,
		cost: { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
		compat: { forceAdaptiveThinking: true, supportsStrictTools: true },
	},
	{
		id: "claude-opus-4-5",
		name: "Claude Opus 4.5 (pix)",
		contextWindow: 200000,
		maxTokens: 64000,
		cost: { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
		compat: { supportsStrictTools: true },
	},
	{
		id: "claude-sonnet-5",
		name: "Claude Sonnet 5 (pix)",
		contextWindow: 1000000,
		maxTokens: 128000,
		cost: { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5 },
		compat: { forceAdaptiveThinking: true, supportsStrictTools: true },
	},
	{
		id: "claude-sonnet-4-6",
		name: "Claude Sonnet 4.6 (pix)",
		contextWindow: 1000000,
		maxTokens: 128000,
		cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
		compat: { forceAdaptiveThinking: true, supportsStrictTools: true },
	},
	{
		id: "claude-sonnet-4-5",
		name: "Claude Sonnet 4.5 (pix)",
		contextWindow: 1000000,
		maxTokens: 64000,
		cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
		compat: { supportsStrictTools: true },
	},
	{
		id: "claude-haiku-4-5",
		name: "Claude Haiku 4.5 (pix)",
		contextWindow: 200000,
		maxTokens: 64000,
		cost: { input: 1, output: 5, cacheRead: 0.1, cacheWrite: 1.25 },
		compat: { supportsStrictTools: true },
	},
];

/** Providers brook retired (11-04: pix-claude-cli). A session pinned to one moves to pix-anthropic with the same model. */
export const RETIRED_PROVIDERS = ["pix-claude-cli"];
export function retiredTarget(model: { provider: string; id: string } | undefined, ids = MODELS.map(m => m.id)): string | undefined {
	return model && RETIRED_PROVIDERS.includes(model.provider) && ids.includes(model.id) ? model.id : undefined;
}
export async function moveRetiredProvider(pi: ExtensionAPI, ctx: any): Promise<void> {
	const id = retiredTarget(ctx?.model);
	if (!id) return;
	const next = ctx.modelRegistry?.find?.(PROVIDER_ID, id);
	if (next && await pi.setModel(next)) { try { ctx.ui.notify(`Moved from ${ctx.model.provider} (retired) to ${PROVIDER_ID}/${id}`, "info"); } catch {} }
}

export default async function (pi: ExtensionAPI) {
	const debug = process.env.PIX_ANTHROPIC_DEBUG === "1";
	const extraBetas: string[] = [];

	pi.registerProvider({
		id: PROVIDER_ID,
		name: "Anthropic Subscription (pix)",
		baseUrl: BASE_URL,
		auth: { apiKey: claudeAuth },
		streamSimple: createPixAnthropicStream({ extraBetas, debug }),
		stream: createPixAnthropicStream({ extraBetas, debug }),

		getModels: () => MODELS.map((m) => ({
			provider: PROVIDER_ID,
			id: m.id,
			name: m.name,
			api: "anthropic-messages" as const,
			baseUrl: BASE_URL,
			reasoning: true,
			input: ["text", "image"] as ("text" | "image")[],
			cost: m.cost,
			contextWindow: m.contextWindow,
			maxTokens: m.maxTokens,
			compat: m.compat as any,
		})),
	});

	// Accounts on the phone page (usage, which account each session runs on, move a session).
	registerHubPlugin("accounts", accountsHub(), accountsRelayAllowed);

	// Poll only the current routable plan login; never renew the default/disabled login as a side effect.
	const stopped = new AbortController();
	let polling = false;
	const poll = async () => {
		if (stopped.signal.aborted || polling) return;
		polling = true;
		try { await pollAccountUsage(AbortSignal.any([stopped.signal, AbortSignal.timeout(20_000)])); }
		catch { /* offline or not logged in: keep the last numbers */ }
		finally { polling = false; }
	};
	let timer: ReturnType<typeof setInterval> | undefined;
	if (typeof pi.on === "function") pi.on("session_start", (_e, ctx) => {
		void moveRetiredProvider(pi, ctx);
		void poll();
		timer ??= setInterval(() => void poll(), USAGE_POLL_MS); timer.unref?.();
	});

	if (typeof pi.on === "function") pi.on("session_shutdown", () => {
		stopped.abort();
		if (timer) clearInterval(timer);
		timer = undefined;
	});

	if (debug) {
		process.stderr.write(
			`[pix-anthropic] registered provider "${PROVIDER_ID}" with ${MODELS.length} models\n`,
		);
	}
}
