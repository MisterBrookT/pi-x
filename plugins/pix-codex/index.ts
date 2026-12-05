import { findPackageJSON } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
// pix-codex: Pi's own OpenAI Codex models and stream, with the login of the account each request is given
// (account/route-decide.ts) out of several local Codex CLI homes, one per ChatGPT account. This plugin sends and reports
// the answer; it never picks or rests an account. ChatGPT plans only, never a
// paid API key or credits. The built-in openai-codex provider stays untouched (rollback = switch the model back).
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import { type Account, accounts, markAlive, markDead, routable } from "../account/accounts.ts";
import { consumeAttempt, finishDispatch, markOutput, reportOutcome, routingFor, type Routing } from "../core/auto-dispatch.ts";
import { classifyCodex } from "../core/route-outcome.ts";
import { pickedRequest } from "../account/route-log.ts";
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
const loadCodexModels = async (): Promise<any[]> => Object.values((await piAi("providers/openai-codex.models.js")).OPENAI_CODEX_MODELS);
const BASE_URL = "https://chatgpt.com/backend-api";
const homeOf = (a: Account) => a.dir!;

/** A ChatGPT usage limit another account can serve. Not overload, not auth, not bad requests. */
export const isCodexQuota = (message: string): boolean => classifyCodex(message).kind === "limit";

/** brook 12-05: one 4u item per dead account (foryou/account-alert.ts), lazy so this plugin loads without 4u. */
const defaultAlert = (id: string, dead: boolean, home?: string) => { void import("../foryou/account-alert.ts").then(m => m.deadAlert(id, dead, undefined, home)).catch(() => {}); };
type Deps = { alert: (id: string, dead: boolean, home?: string) => void; accounts: () => Account[]; picked: (model: string, session?: string) => Routing; token: (home: string, signal?: AbortSignal) => Promise<string>; inner?: CodexStream };
const defaults: Deps = { alert: defaultAlert, accounts: () => accounts("codex"), picked: (model, session) => pickedRequest(model, "codex", session), token: (home, signal) => codexToken(home, { signal }) };

/**
 * Send to the accounts the decision named, in its order (account/route-decide.ts), and report each answer. Only an error
 * before any output, that is a usage limit, a refused login (the account is marked dead) or an unreadable login, moves on to the next account.
 */
export function createPixCodexStream(deps: Partial<Deps> = {}) {
	const d = { ...defaults, ...deps };
	return (model: any, context: any, options: any = {}) => {
		const out = createAssistantMessageEventStream();
		void (async () => {
			const session = options?.sessionId as string | undefined;
			const auto = routingFor(model, session), routing = auto ?? d.picked(`${model.provider}/${model.id}`, session);
			const known = new Map(d.accounts().map(a => [a.id, a]));
			const order = routing.allowedAccountIds.flatMap(id => known.get(id) ?? []);
			let last: any;
			try {
			for (let i = 0; i < order.length; i++) {
				const account = order[i]!, more = i < order.length - 1;
				if (!consumeAttempt(routing.token, account.id)) continue;
				let apiKey: string;
				try { apiKey = await d.token(homeOf(account), options?.signal); }
				catch (e) {
					if (!options?.signal?.aborted) reportOutcome(routing.token, account.id, { kind: "auth", scope: "account", reason: "token" });
					last = { type: "error", reason: "error", error: errorMessage(model, String((e as Error).message)) }; continue;
				}
				// With another account left, a usage limit fails fast here instead of sleeping in Pi's retry loop.
				const inner = (d.inner ?? await loadCodexStream())({ ...model, provider: "openai-codex" }, context, { ...options, apiKey, ...(more || auto ? { maxRetries: 0 } : {}) });
				let forwarded = false, rotate = false;
				for await (const ev of inner as AsyncIterable<any>) {
					if (!forwarded && ev.type === "error") {
						const outcome = classifyCodex(String(ev.error?.errorMessage ?? ""));
						if (!options?.signal?.aborted && (outcome.kind === "limit" || outcome.kind === "auth")) {
							reportOutcome(routing.token, account.id, outcome);
							if (outcome.kind === "auth") { markDead(account); d.alert(account.id, true, account.dir); }
							if (more) { rotate = true; break; }
						}
					}
					forwarded = true;
					if (auto && ev.type !== "error" && ev.type !== "start") markOutput(auto.token);
					out.push(relabel(ev, model.provider));
					if (ev.type === "done") { reportOutcome(routing.token, account.id, { kind: "ok" }); if (markAlive(account.id)) d.alert(account.id, false, account.dir); }
				}
				if (!rotate) { out.end(); return; }
			}
			} finally { if (!auto) finishDispatch(routing.token); }
			out.push(last ?? { type: "error", reason: "error", error: errorMessage(model, "pix-codex: no ChatGPT account ready. Sign in with: CODEX_HOME=~/.codex-<name> codex login --device-auth") });
			out.end();
		})();
		return out;
	};
}

const relabel = (ev: any, provider: string) => {
	for (const k of ["partial", "message", "error"]) if (ev[k] && typeof ev[k] === "object") ev[k] = { ...ev[k], provider };
	return ev;
};
const errorMessage = (model: any, text: string) => ({
	role: "assistant", content: [], api: model.api, provider: model.provider, model: model.id, stopReason: "error", errorMessage: text, timestamp: Date.now(),
	usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
});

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
			async check() { return accounts("codex").some(a => routable(a)) ? { type: "api_key" as const, source: "Codex CLI" } : undefined; },
			async resolve() { if (!accounts("codex").some(a => routable(a))) throw new Error("pix-codex: no ChatGPT account ready"); return { auth: { apiKey: "per-request" }, source: "Codex CLI" }; },
		} } as any,
		streamSimple: stream as any,
		stream: stream as any,
		getModels: () => codexModels.map((m: any) => ({ ...m, provider: PROVIDER_ID, name: `${m.name} (pix)` })),
	} as any);
	// brook 12-02: pi-ai keeps the Codex WebSocket open 5 min for reuse; in `pi -p` (the 4u round) that held the child
	// alive past its 120 s cap and every round "failed". Close the sockets when the session ends.
	pi.on("session_shutdown", async () => { try { (await piAi("api/openai-codex-responses.js")).closeOpenAICodexWebSocketSessions?.(); } catch { /* best effort */ } });

	// Usage is read by the always-running hub service (usage.ts), not by each session.
}
