import { quiet } from "../shared/host-services.ts";
import { accountHost, bindAccountHost } from "../account/store.ts";
import { homedir } from "node:os";
import { findPackageJSON } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
// phi-codex: Pi's own OpenAI Codex models and stream, with the login of the account each request is given
// (account/route-decide.ts) out of several local Codex CLI homes, one per ChatGPT account. This plugin sends and reports
// the answer; it never picks or rests an account. ChatGPT plans only, never a
// paid API key or credits. The built-in openai-codex provider stays untouched (rollback = switch the model back).
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import { type Account, accounts, markAlive, markDead, routable } from "../account/accounts.ts";
import { classifyCodex } from "../shared/route-outcome.ts";
import { accountOrder, reportAnswer } from "../account/route-log.ts";
import { networkCause, noteNetworkFailure } from "../account/network-log.ts";
import { codexToken } from "./codex-auth.ts";
import { PROVIDERS, registerNames } from "../shared/provider-ids.ts";

// The current name; the provider is registered under both names (shared/provider-ids.ts) so old and new sessions resolve.
export const PROVIDER_ID: string = PROVIDERS.codex.current;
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

type Deps = { accounts: () => Account[]; order: (model: string, session?: string) => string[]; report: typeof reportAnswer; token: (home: string, signal?: AbortSignal) => Promise<string>; inner?: CodexStream };
const defaults: Deps = { accounts: () => accounts("codex"), order: (model, session) => accountOrder(model, "codex", session), report: reportAnswer, token: (home, signal) => codexToken(home, { signal }) };

/**
 * Send to the accounts the decision named, in its order (account/route-decide.ts), and report each answer. Only an error
 * before any output, that is a usage limit, a refused login (the account is marked dead) or an unreadable login, moves on to the next account.
 */
export function createPhiCodexStream(deps: Partial<Deps> = {}) {
	const d = { ...defaults, ...deps };
	return (model: any, context: any, options: any = {}) => {
		const out = createAssistantMessageEventStream();
		void quiet(() => (async () => {
			const session = options?.sessionId as string | undefined;
			// The account layer, the same for Auto and a picked model (account/route-log.ts accountOrder).
			const modelKey = `${model.provider}/${model.id}`, known = new Map(d.accounts().map(a => [a.id, a]));
			const order = d.order(modelKey, session).flatMap(id => known.get(id) ?? []);
			const report = (id: string, outcome: Parameters<typeof reportAnswer>[4]) => d.report(modelKey, "codex", session, id, outcome);
			let last: any;
			for (let i = 0; i < order.length; i++) {
				const account = order[i]!, more = i < order.length - 1;
				let apiKey: string;
				try { apiKey = await d.token(homeOf(account), options?.signal); }
				catch (e) {
					// A login that could not be renewed because the network failed is no fault of the account.
					if (options?.signal?.aborted) { /* cancelled: nothing to report */ }
					else if (networkCause(e)) noteNetworkFailure(model.provider, "https://auth.openai.com", e);
					else report(account.id, { kind: "auth", scope: "account", reason: "token" });
					last = { type: "error", reason: "error", error: errorMessage(model, String((e as Error).message)) }; continue;
				}
				// With another account left, a usage limit fails fast here instead of sleeping in Pi's retry loop.
				const inner = (d.inner ?? await loadCodexStream())({ ...model, provider: "openai-codex" }, context, { ...options, apiKey, ...(more ? { maxRetries: 0 } : {}) });
				let forwarded = false, rotate = false;
				for await (const ev of inner as AsyncIterable<any>) {
					if (ev.type === "error" && !options?.signal?.aborted) noteNetworkFailure(model.provider, model.baseUrl ?? BASE_URL, ev.error?.errorMessage);
					if (!forwarded && ev.type === "error") {
						const outcome = classifyCodex(String(ev.error?.errorMessage ?? ""));
						if (!options?.signal?.aborted && (outcome.kind === "limit" || outcome.kind === "auth")) {
							report(account.id, outcome);
							// brook 12-05: kv accounts-health records it; /account shows the account as signed out.
							if (outcome.kind === "auth") markDead(account);
							if (more) { rotate = true; break; }
						}
					}
					forwarded = true;
					out.push(relabel(ev, model.provider));
					if (ev.type === "done") { report(account.id, { kind: "ok" }); markAlive(account.id); }
				}
				if (!rotate) { out.end(); return; }
			}
			out.push(last ?? { type: "error", reason: "error", error: errorMessage(model, "pi-codex: no ChatGPT account ready. Sign in with: CODEX_HOME=~/.codex-<name> codex login --device-auth") });
			out.end();
		})());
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
	bindAccountHost(pi);
	const useLocal = () => !accountHost().accounts && !accounts("codex").length;
	const localHome = () => process.env.CODEX_HOME || join(homedir(), ".codex");
	const local = createPhiCodexStream({
		accounts: () => [{ id: "local", label: "Codex CLI", provider: "codex", dir: localHome() }],
		order: () => ["local"], report() {},
	});
	const routed = createPhiCodexStream();
	const stream = (...args: Parameters<typeof routed>) => (useLocal() ? local : routed)(...args);
	const codexModels = await loadCodexModels();
	// The real token is chosen per request inside the stream; this only says "configured" when a login exists.
	const auth = { apiKey: {
		name: "Codex CLI logins",
		async check() { if (useLocal()) return codexToken(localHome()).then(() => ({ type: "api_key" as const, source: "Codex CLI" }), () => undefined); return accounts("codex").some(a => routable(a)) ? { type: "api_key" as const, source: "Codex CLI" } : undefined; },
		async resolve() { if (useLocal()) return { auth: { apiKey: await codexToken(localHome()) }, source: "Codex CLI" }; if (!accounts("codex").some(a => routable(a))) throw new Error("pi-codex: no ChatGPT account ready"); return { auth: { apiKey: "per-request" }, source: "Codex CLI" }; },
	} } as any;
	registerNames(pi, PROVIDER_ID, id => pi.registerProvider({
		id,
		name: "ChatGPT accounts (phi)",
		baseUrl: BASE_URL,
		auth,
		streamSimple: stream as any,
		stream: stream as any,
		// The other name resolves (a saved session, a setting) but is not offered: the model list shows each model once.
		...(id === PROVIDER_ID ? {} : { filterModels: () => [] }),
		getModels: () => codexModels.map((m: any) => ({ ...m, provider: id, name: `${m.name} (phi)` })),
	} as any));
	// brook 12-02: pi-ai keeps the Codex WebSocket open 5 min for reuse; in `pi -p` (the 4u round) that held the child
	// alive past its 120 s cap and every round "failed". Close the sockets when the session ends.
	pi.on("session_shutdown", async () => { try { (await piAi("api/openai-codex-responses.js")).closeOpenAICodexWebSocketSessions?.(); } catch { /* best effort */ } });

	// Usage is read by the always-running hub service (usage.ts), not by each session.
}
