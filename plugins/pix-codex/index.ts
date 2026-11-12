import { findPackageJSON } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
// pix-codex: Pi's own OpenAI Codex models and stream, with the login chosen per request by AccountKit across several
// local Codex CLI homes (one per ChatGPT account). Same rules as Claude: per-session sticky pick, switch only to an
// account in a strictly higher 25% band of what is left, cool down after a usage limit. ChatGPT plans only, never a
// paid API key or credits. The built-in openai-codex provider stays untouched (rollback = switch the model back).
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import { type Account, coolDown, leftFromCodexUsage, plan, recordUsage, recordAccountUsed, setActive, usage } from "../../packages/accountkit/index.ts";
import { consumeAttempt, reportFailure, markOutput, routingFor } from "../core/auto-dispatch.ts";
import { accountIdOf, codexToken } from "./codex-auth.ts";

export const PROVIDER_ID = "pix-codex";
// pi-ai's real package dir, found by Node's resolver from this file. Pi's loader aliases the bare
// "@earendil-works/pi-ai" specifier to an extension view, so neither a bare subpath import nor a path
// relative to the loader works (Pi 1.5 looked under pi-coding-agent/dist/core/extensions/).
const piAiDir = () => dirname(findPackageJSON("@earendil-works/pi-ai", import.meta.url)!);
const piAi = async (rel: string) => import(pathToFileURL(join(piAiDir(), "dist", rel)).href);
type CodexStream = (model: any, context: any, options: any) => AsyncIterable<any>;
let codexStreamSimple: CodexStream | undefined;
const loadCodexStream = async (): Promise<CodexStream> => codexStreamSimple ??= (await piAi("api/openai-codex-responses.js")).streamSimple;
export const loadCodexModels = async (): Promise<any[]> => Object.values((await piAi("providers/openai-codex.models.js")).OPENAI_CODEX_MODELS);
const BASE_URL = "https://chatgpt.com/backend-api";
const homeOf = (a: Account) => a.dir!;

/** A ChatGPT usage limit another account can serve. Not overload, not auth, not bad requests. */
export function isCodexQuota(message: string): boolean {
	return /usage limit|usage_limit_reached|usage_not_included|rate_limit_exceeded|hit your ChatGPT usage/i.test(message);
}

type Deps = { plan: typeof plan; token: (home: string, signal?: AbortSignal) => Promise<string>; inner?: CodexStream };
const defaults: Deps = { plan, token: (home, signal) => codexToken(home, { signal }) };

/** Try accounts best-first. Only an error before any output, that is a usage limit, moves on to the next account. */
export function createPixCodexStream(deps: Partial<Deps> = {}) {
	const d = { ...defaults, ...deps };
	return (model: any, context: any, options: any = {}) => {
		const out = createAssistantMessageEventStream();
		void (async () => {
			const session = options?.sessionId as string | undefined;
			const routing = routingFor(model, session);
			const order = d.plan(Date.now(), session, "codex").filter(a => !routing || routing.allowedAccountIds.includes(a.id));
			let last: any;
			for (let i = 0; i < order.length; i++) {
				const account = order[i]!, more = i < order.length - 1;
				if (routing && !consumeAttempt(routing.token, account.id)) continue;
				let apiKey: string;
				try { apiKey = await d.token(homeOf(account), options?.signal); }
				catch (e) { last = { type: "error", reason: "error", error: errorMessage(model, String((e as Error).message)) }; continue; }
				// With another account left, a usage limit fails fast here instead of sleeping in Pi's retry loop.
				const inner = (d.inner ?? await loadCodexStream())({ ...model, provider: "openai-codex" }, context, { ...options, apiKey, ...(more || routing ? { maxRetries: 0 } : {}) });
				let forwarded = false, rotate = false;
				for await (const ev of inner as AsyncIterable<any>) {
					if (!forwarded && ev.type === "error") {
						const msg = String(ev.error?.errorMessage ?? "");
						if (!options?.signal?.aborted && isCodexQuota(msg)) {
							if (routing) reportFailure(routing.token, account.id, "model");
							else coolDown(account.id, {});
							if (more) { rotate = true; break; }
						}
					}
					forwarded = true;
					if (routing && ev.type !== "error" && ev.type !== "start") markOutput(routing.token);
					out.push(relabel(ev, model.provider));
					if (ev.type === "done") { setActive(account.id, "codex"); if (session) recordAccountUsed(session, account.id, "codex"); };
				}
				if (!rotate) { out.end(); return; }
			}
			out.push(last ?? { type: "error", reason: "error", error: errorMessage(model, "pix-codex: no ChatGPT account ready. Sign in with: CODEX_HOME=~/.codex-<name> codex login --device-auth") });
			out.end();
		})();
		return out;
	};
}

// Account usage moves slowly and the endpoint is rate limited: refresh every 5 minutes.
const USAGE_POLL_MS = 5 * 60_000;
const relabel = (ev: any, provider: string) => {
	for (const k of ["partial", "message", "error"]) if (ev[k] && typeof ev[k] === "object") ev[k] = { ...ev[k], provider };
	return ev;
};
const errorMessage = (model: any, text: string) => ({
	role: "assistant", content: [], api: model.api, provider: model.provider, model: model.id, stopReason: "error", errorMessage: text, timestamp: Date.now(),
	usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
});

/** Read % left for each ready Codex account (no model call), at most every 4 minutes per account. */
export async function pollCodexUsage(signal: AbortSignal, deps: { plan?: typeof plan; token?: Deps["token"]; fetch?: typeof fetch } = {}): Promise<void> {
	for (const account of (deps.plan ?? plan)(Date.now(), undefined, "codex")) {
		signal.throwIfAborted();
		if (Date.now() - (usage()[account.id]?.checkedAt ?? 0) < 4 * 60_000) continue;
		const token = await (deps.token ?? defaults.token)(homeOf(account), signal);
		const res = await (deps.fetch ?? fetch)(`${BASE_URL}/wham/usage`, {
			headers: { authorization: `Bearer ${token}`, "chatgpt-account-id": accountIdOf(token) ?? "", "user-agent": "pix-codex" }, signal,
		});
		if (res.ok) recordUsage(account.id, leftFromCodexUsage(await res.json() as any));
	}
}

export default async function (pi: ExtensionAPI) {
	const stream = createPixCodexStream();
	const codexModels = await loadCodexModels();
	pi.registerProvider({
		id: PROVIDER_ID,
		name: "ChatGPT accounts (pix)",
		baseUrl: BASE_URL,
		// The real token is chosen per request inside the stream; this only says "configured" when a login exists.
		auth: { apiKey: {
			name: "Codex CLI logins",
			async check() { return plan(Date.now(), undefined, "codex").length ? { type: "api_key" as const, source: "Codex CLI" } : undefined; },
			async resolve() { if (!plan(Date.now(), undefined, "codex").length) throw new Error("pix-codex: no ChatGPT account ready"); return { auth: { apiKey: "per-request" }, source: "Codex CLI" }; },
		} } as any,
		streamSimple: stream as any,
		stream: stream as any,
		getModels: () => codexModels.map((m: any) => ({ ...m, provider: PROVIDER_ID, name: `${m.name} (pix)` })),
	} as any);

	const stopped = new AbortController();
	let polling = false, timer: ReturnType<typeof setInterval> | undefined;
	const poll = async () => {
		if (stopped.signal.aborted || polling) return;
		polling = true;
		try { await pollCodexUsage(AbortSignal.any([stopped.signal, AbortSignal.timeout(20_000)])); } catch { /* keep the last numbers */ }
		finally { polling = false; }
	};
	pi.on?.("session_start", () => { void poll(); timer ??= setInterval(() => void poll(), USAGE_POLL_MS); timer.unref?.(); });
	pi.on?.("session_shutdown", () => { stopped.abort(); if (timer) clearInterval(timer); timer = undefined; });
}
