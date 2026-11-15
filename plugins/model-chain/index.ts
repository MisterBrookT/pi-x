import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Text } from "@earendil-works/pi-tui";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { bandWidth } from "../../packages/accountkit/index.ts";
import { AUTO_KEY } from "../core/model-auto.ts";
import { finishDispatch } from "../core/auto-dispatch.ts";
import { DEFAULT_RULE, validRule, type Stage } from "../core/route-decide.ts";
import { EXHAUSTED, current, evidence, openRequest, pins } from "../core/route-log.ts";
export { evidence, pins };
import { CONTEXT_LIMIT, capContext, installContextCap, loadScope, overLimit, refresh } from "./context-cap.ts";
import { modelSync } from "./model-sync.ts";
export { CONTEXT_LIMIT, capContext };

export const DEFAULT_CHAIN = DEFAULT_RULE.map(s => s.model);
const home = () => process.env.PIX_HOME ?? join(homedir(), ".pix");
const FAMILY: Record<string, Stage["family"]> = { "pix-anthropic": "claude", anthropic: "claude", "pix-codex": "codex", "openai-codex": "codex" };
const familyOf = (model: string) => FAMILY[String(model).split("/")[0]!];

/**
 * The routing rule: DEFAULT_RULE, or "stages" in $PIX_HOME/model-chain.json, e.g.
 * {"stages":[{"model":"pix-anthropic/claude-opus-5-5","budget":3},{"model":"pix-codex/gpt-6.1-sol","budget":2}]}
 * (an older "chain" list of model names still works, with budget 1 per entry). Only Claude and Codex models.
 */
export function config(override?: string[]): { chain: string[]; stages: Stage[] } {
	let saved: any = {};
	try { saved = JSON.parse(readFileSync(join(home(), "model-chain.json"), "utf8")); } catch (e: any) { if (e.code !== "ENOENT") throw new Error("Invalid model-chain.json: not JSON"); }
	const names: string[] | undefined = override ?? (saved.stages ? undefined : saved.chain);
	const raw: any[] = names ? (Array.isArray(names) ? names.map((model, i) => ({ model, budget: DEFAULT_RULE[i]?.model === model ? DEFAULT_RULE[i]!.budget : 1 })) : [null]) : saved.stages ?? DEFAULT_RULE;
	const stages = Array.isArray(raw) ? raw.map(s => s && typeof s === "object" ? { model: s.model, family: familyOf(s.model), budget: s.budget } : s) : raw;
	if (!validRule(stages)) throw new Error("Invalid routing policy: a list of {model, budget 1-10}, Claude and Codex models only, each model once");
	return { chain: stages.map(s => s.model), stages };
}
export const limited = (text: string) => /\b429\b|rate.?limit|quota.{0,30}(exhaust|exceed)|usage limit|no Claude account ready|account.{0,30}left\s*[=:]\s*0\b|insufficient.{0,10}(balance|credit)/i.test(text);
export const key = (m: any) => `${m?.provider}/${m?.id}`;

export default function modelChain(pi: ExtensionAPI) {
	pi.registerMessageRenderer?.("pix-model-chain", (m, _options, theme) => new Text(theme.fg("dim", String(m.content)), 0, 0));
	// Nothing about the route is kept here: every request asks decide() again from the shared files (core/route-decide.ts, core/route-log.ts).
	// A session keeps only its request in flight.
	let effective: any, registry: any;
	let active: { token: string; modelKey: string } | undefined, hops = 0, quiet = 0;
	// The last failed request of this turn: its transcript entry, and whether it taught the route anything.
	let failed: { id: string; modelKey: string; learned: number; output: boolean } | undefined;
	const drop = () => { if (active) finishDispatch(active.token); active = undefined; };
	const now = () => current({ home: home(), rule: config().stages, accounts: evidence(), pin: pins(), band: bandWidth(), find: (p, id) => registry.find(p, id) });

	pi.events?.on("pix:auto-model:query", (q: any) => { q.model = effective; });
	pi.registerVirtualModel?.({ provider: "pix-auto", id: "auto", name: "Auto", contextWindow: CONTEXT_LIMIT, thinkingLevels: ["off", "low", "medium", "high"],
		route(request, ctx) {
			registry = ctx.modelRegistry;
			const d = now(), [provider, id] = d.model.split("/");
			// An earlier request of this session may still be in flight (a side question, /btw): its allowance stays open so
			// its late report is kept; only the newest one is `active`.
			// This request's accounts; the provider plugin finds them by session and model (core/auto-dispatch.ts).
			const routing = openRequest(d.model, d.accounts, config().stages[d.stage]!.family, ctx.sessionManager?.getSessionId?.(), { home: home() });
			active = { token: routing.token, modelKey: d.model };
			effective = capContext(ctx.modelRegistry.find(provider!, id!));
			return { model: effective, thinkingLevel: request.thinkingLevel, state: { effective: key(effective) } };
		},
	});
	// brook 11-12 "dont lock, i can select other model": nothing here changes the session's model. Pi keeps it on resume and
	// reload, a pick (/model, Ctrl+P) stays, and a failure on a picked model never touches Auto's route.
	// The session's model object may carry an older cap: it was lowered in place, or picked from the startup model list
	// (Ctrl+P), whose objects were built under the old cap (brook 11-14: Opus picked by hand still read 200k). Take the
	// catalog's value at start and on every pick.
	const fresh = (m: any, registry?: any) => { refresh(m, registry); };
	pi.on("model_select", (e: any, ctx: any) => { loadScope(); fresh(e?.model, ctx?.modelRegistry); });
	// brook 11-14 "the footer still shows 200k, seems reload changed something": the two panes that kept working on Opus
	// read 200k after the reload while idle ones read 220k, so something hands the session a model object with the old
	// window during a turn. Whatever does it, the session's own model is set back to the cap at every turn edge, so the
	// footer and the compaction check (both read ctx.model) always see CONTEXT_LIMIT.
	for (const ev of ["turn_start", "turn_end", "message_end", "agent_end"] as const) pi.on(ev as any, (_e: any, ctx: any) => { fresh(ctx?.model, ctx?.modelRegistry); });
	// brook 11-14: a model pick or scope change in one session goes to all of them (model-sync.ts).
	if (typeof pi.setModel === "function") modelSync(pi);
	pi.on("session_start", (_e, ctx) => {
		// Providers hand out fresh model objects per lookup; wrap the catalog so footer, compaction and dispatch all see the cap (CONTEXT_LIMIT).
		const wrapped = installContextCap(ctx.modelRegistry);
		// The session's own model object may still carry an older cap (it was lowered in place): take the catalog's value.
		fresh(ctx.model, ctx.modelRegistry);
		const over = overLimit(ctx.modelRegistry);
		if (!wrapped || over.length) ctx.ui?.notify?.(`Context cap not applied: ${wrapped ? over.slice(0, 3).join(", ") : "Pi model catalog shape changed"}`, "warning");
		// brook 11-13 "current footer only show auto instead of auto(fable5-2)": after a start or reload no request has been
		// routed yet, so the footer had no model to name until the next answer. Ask decide once here.
		try { registry = ctx.modelRegistry; const [provider, id] = now().model.split("/"); effective = capContext(ctx.modelRegistry.find(provider!, id!)); } catch { /* no route now: plain "Auto" */ }
	});
	pi.on("before_agent_start", () => { hops = 0; quiet = 0; failed = undefined; drop(); });
	// What a request's accounts answered went to the shared log the moment the provider reported it (core/route-log.ts openRequest),
	// so a limit on the first account is remembered even when the second one answered, whatever the final error text says.
	pi.on("turn_end", (e, ctx) => {
		const m = e.message as any;
		if (key(ctx.model) !== AUTO_KEY || m.role !== "assistant") return;
		const was = active, dispatch = was && finishDispatch(was.token);
		active = undefined;
		const n = dispatch?.failures.size ?? 0;
		if (m.stopReason === "error" && was && (n || limited(m.errorMessage ?? ""))) failed = { id: e.messageEntryId, modelKey: was.modelKey, learned: n, output: !!dispatch?.output };
		else { failed = undefined; if (m.stopReason !== "error") hops = 0; }
	});
	// An error turn cannot continue inside the low-level loop: retry at final settlement, on whatever decide() says now.
	pi.on("agent_before_settle", (e, ctx) => {
		if (key(ctx.model) !== AUTO_KEY || e.outcome !== "error" || !failed || !registry) return;
		const was = failed;
		failed = undefined;
		// Only an error before any output moves on, and one turn can never move more often than the rule has accounts.
		if (was.output || hops >= config().stages.reduce((n, st) => n + st.budget, 0)) return;
		const notice = (content: string) => ({ type: "custom_message" as const, customType: "pix-model-chain", content, display: true });
		let next;
		try { next = now(); }
		catch (error) { const text = String((error as Error).message); return text === EXHAUSTED ? { entries: [notice(text)] } : void ctx.ui?.notify?.(text, "error"); }
		const edit = { type: "context_edit" as const, targetId: was.id, replacement: null };
		// Nothing was learned (no account answered with a limit): retry once, without a notice.
		if (!was.learned && next.model === was.modelKey) return quiet++ ? undefined : { entries: [edit], continue: true };
		hops++;
		const text = next.model === was.modelKey ? `Auto: another account on ${next.model.split("/")[1]}` : `Auto switched to ${next.model.split("/")[1]}`;
		// Omit just the failed assistant, never the user or any completed tool result. No prompt is sent again.
		return { entries: [edit, { type: "custom" as const, customType: "pix-model-route", data: { effective: next.model } }, notice(text)], continue: true };
	});
}
