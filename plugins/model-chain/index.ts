import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Text } from "@earendil-works/pi-tui";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { accounts, bandWidth, routable, usage } from "../../packages/accountkit/index.ts";
import { AUTO_KEY } from "../core/model-auto.ts";
import { createDispatch, finishDispatch } from "../core/auto-dispatch.ts";
import { Coordinator, DEFAULT_POLICY, EXHAUSTED, validPolicy, type Evidence, type Stage } from "./coordinator.ts";
import { CONTEXT_LIMIT, capContext, installContextCap, overLimit } from "./context-cap.ts";
export { CONTEXT_LIMIT, capContext };

export const DEFAULT_CHAIN = DEFAULT_POLICY.map(s => s.model);
const home = () => process.env.PIX_HOME ?? join(homedir(), ".pix");
const FAMILY: Record<string, Stage["family"]> = { "pix-anthropic": "claude", anthropic: "claude", "pix-codex": "codex", "openai-codex": "codex" };
const familyOf = (model: string) => FAMILY[String(model).split("/")[0]!];

/**
 * The routing rule: DEFAULT_POLICY, or "stages" in $PIX_HOME/model-chain.json, e.g.
 * {"stages":[{"model":"pix-anthropic/claude-opus-5-5","budget":3},{"model":"pix-codex/gpt-6.1-sol","budget":2}]}
 * (an older "chain" list of model names still works, with budget 1 per entry). Only Claude and Codex models.
 */
export function config(override?: string[]): { chain: string[]; stages: Stage[] } {
	let saved: any = {};
	try { saved = JSON.parse(readFileSync(join(home(), "model-chain.json"), "utf8")); } catch (e: any) { if (e.code !== "ENOENT") throw new Error("Invalid model-chain.json: not JSON"); }
	const names: string[] | undefined = override ?? (saved.stages ? undefined : saved.chain);
	const raw: any[] = names ? (Array.isArray(names) ? names.map((model, i) => ({ model, budget: DEFAULT_POLICY[i]?.model === model ? DEFAULT_POLICY[i]!.budget : 1 })) : [null]) : saved.stages ?? DEFAULT_POLICY;
	const stages = Array.isArray(raw) ? raw.map(s => s && typeof s === "object" ? { model: s.model, family: familyOf(s.model), budget: s.budget } : s) : raw;
	if (!validPolicy(stages)) throw new Error("Invalid routing policy: a list of {model, budget 1-10}, Claude and Codex models only, each model once");
	return { chain: stages.map(s => s.model), stages };
}
export const limited = (text: string) => /\b429\b|rate.?limit|quota.{0,30}(exhaust|exceed)|usage limit|no Claude account ready|account.{0,30}left\s*[=:]\s*0\b|insufficient.{0,10}(balance|credit)/i.test(text);
export const key = (m: any) => `${m?.provider}/${m?.id}`;

/**
 * What accountkit knows about every Claude and Codex account. Disabled, signed-out, organization-denied and cooling
 * accounts are not eligible; nothing here ever enables one. A 401 is not remembered from the health file: the request
 * that gets one reports it, and the account then waits for a fresh usage reading like any other failure.
 */
export function evidence(now = Date.now()): Evidence[] {
	const u = usage();
	return [...accounts("claude"), ...accounts("codex")].map(a => {
		const use = u[a.id], cooling = !!use?.coolUntil && use.coolUntil > now;
		return { id: a.id, family: a.provider === "codex" ? "codex" : "claude", eligible: routable(a, now) && !cooling,
			left: use?.left, checkedAt: use?.checkedAt, resetAt: Date.parse(use?.resetsAt ?? "") || undefined };
	});
}

export default function modelChain(pi: ExtensionAPI) {
	pi.registerMessageRenderer?.("pix-model-chain", (m, _options, theme) => new Text(theme.fg("dim", String(m.content)), 0, 0));
	// All routing state is global ($PIX_HOME/route.json). A session keeps only its request in flight.
	let coordinator: Coordinator | undefined, attempts = 0, effective: any;
	let active: { token: string; routeToken: string; modelKey: string } | undefined, failed: string | undefined, hops = 0, quiet = 0;
	const drop = () => { if (active) finishDispatch(active.token); active = undefined; };
	const ready = (registry: any) => coordinator ??= (() => { const policy = config().stages; attempts = policy.reduce((n, st) => n + st.budget, 0); return new Coordinator({ home: home(), policy, accounts: evidence, band: bandWidth, find: (p, id) => registry.find(p, id) }); })();

	pi.events?.on("pix:auto-model:query", (q: any) => { q.model = effective; });
	pi.registerVirtualModel?.({ provider: "pix-auto", id: "auto", name: "Auto", contextWindow: CONTEXT_LIMIT, thinkingLevels: ["off", "low", "medium", "high"],
		route(request, ctx) {
			const r = ready(ctx.modelRegistry).select(), [provider, id] = r.modelKey.split("/");
			drop();
			// This request's allowance; the provider plugin finds it by session and model and spends it (core/auto-dispatch.ts).
			const routing = createDispatch(r, ctx.sessionManager?.getSessionId?.());
			active = { token: routing.token, routeToken: r.routeToken, modelKey: r.modelKey };
			effective = capContext(ctx.modelRegistry.find(provider!, id!));
			return { model: effective, thinkingLevel: request.thinkingLevel, state: { effective: key(effective) } };
		},
	});
	// brook 11-12 "dont lock, i can select other model": nothing here changes the session's model. Pi keeps it on resume and
	// reload, a pick (/model, Ctrl+P) stays, and a failure on a picked model never touches Auto's route.
	pi.on("session_start", (_e, ctx) => {
		coordinator = undefined;
		// Providers hand out fresh model objects per lookup; wrap the catalog so footer, compaction and dispatch all see <=200K.
		const wrapped = installContextCap(ctx.modelRegistry);
		if (ctx.model) capContext(ctx.model);
		const over = overLimit(ctx.modelRegistry);
		if (!wrapped || over.length) ctx.ui?.notify?.(`Context cap not applied: ${wrapped ? over.slice(0, 3).join(", ") : "Pi model catalog shape changed"}`, "warning");
	});
	pi.on("before_agent_start", () => { hops = 0; quiet = 0; failed = undefined; drop(); });
	// An error turn cannot continue inside the low-level loop. Remember the failed entry and retry at final settlement.
	pi.on("turn_end", (e, ctx) => {
		const m = e.message as any;
		if (key(ctx.model) !== AUTO_KEY || m.role !== "assistant") return;
		if (m.stopReason === "error" && limited(m.errorMessage ?? "")) failed = e.messageEntryId;
		else { failed = undefined; drop(); if (m.stopReason !== "error") hops = 0; }
	});
	// agent_end comes before agent_before_settle: a failed request keeps its receipt until settlement.
	pi.on("agent_end", () => { if (!failed) drop(); });
	pi.on("agent_before_settle", (e, ctx) => {
		if (key(ctx.model) !== AUTO_KEY || e.outcome !== "error" || !failed || !active || !coordinator) return;
		const id = failed, was = active, dispatch = finishDispatch(was.token);
		failed = undefined; active = undefined;
		// Only a quota error before any output moves on, and one request can never move more often than the rule has accounts.
		if (dispatch?.output || hops >= attempts) return;
		const notice = (content: string) => ({ type: "custom_message" as const, customType: "pix-model-chain", content, display: true });
		let next;
		try { next = coordinator.fail(was.routeToken, [...(dispatch?.failures ?? [])]); }
		catch (error) { const text = String((error as Error).message); return text === EXHAUSTED ? { entries: [notice(text)] } : void ctx.ui?.notify?.(text, "error"); }
		const edit = { type: "context_edit" as const, targetId: id, replacement: null };
		// Nothing was recorded (no account answered with a limit): retry the same stage once, without a notice.
		if (next.routeToken === was.routeToken) return quiet++ ? undefined : { entries: [edit], continue: true };
		hops++;
		const text = next.modelKey === was.modelKey ? `Auto: another account on ${next.modelKey.split("/")[1]}` : `Auto switched to ${next.modelKey.split("/")[1]}`;
		// Omit just the failed assistant, never the user or any completed tool result. No prompt is sent again.
		return { entries: [edit, { type: "custom" as const, customType: "pix-model-route", data: { effective: next.modelKey } }, notice(text)], continue: true };
	});
}
