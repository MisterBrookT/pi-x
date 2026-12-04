import { registerMessageRenderer } from "../core/shown-renderers.ts";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Text } from "@earendil-works/pi-tui";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { AUTO_KEY } from "../core/model-auto.ts";
import { finishDispatch } from "../core/auto-dispatch.ts";
import { DEFAULT_MODELS, defaultModels, type Family, type Model } from "./route-decide.ts";
import { EXHAUSTED, current, evidence, openRequest, pins, seats } from "./route-log.ts";
export { evidence, pins };
import { contextLimit, capContext, installContextCap, loadScope, overLimit, refresh } from "./context-cap.ts";
import { modelSync, savedPicker } from "./model-sync.ts";
export { capContext };

export const DEFAULT_CHAIN = DEFAULT_MODELS.map(s => s.model);
const home = () => process.env.PIX_HOME ?? join(homedir(), ".pix");
const FAMILY: Record<string, Family> = { "pix-anthropic": "claude", anthropic: "claude", "pix-codex": "codex", "openai-codex": "codex" };
const familyOf = (model: string) => FAMILY[String(model).split("/")[0]!];

/**
 * Auto's model order (brook 11-16): the session's scoped models, top to bottom (ctx.getScopedModels, else settings.json
 * enabledModels), Claude and Codex models only. No scoped list: DEFAULT_MODELS. Pass `list` to give the order directly.
 */
export function config(list?: string[], ctx?: any): { chain: string[]; models: Model[] } {
	const scoped: string[] = list ?? (ctx?.getScopedModels?.() ?? []).map((s: any) => key(s.model));
	const names = (scoped.length ? scoped : list ? [] : savedPicker()).filter(m => !m.includes("*"));
	const picked = [...new Set(names)].filter(m => familyOf(m)).map(model => ({ model, family: familyOf(model)! }));
	if (list && picked.length !== list.length) throw new Error("Invalid routing policy: Claude and Codex models only");
	const models = picked.length ? picked : defaultModels();
	return { chain: models.map(m => m.model), models };
}
export const limited = (text: string) => /\b429\b|rate.?limit|quota.{0,30}(exhaust|exceed)|usage limit|no Claude account ready|account.{0,30}left\s*[=:]\s*0\b|insufficient.{0,10}(balance|credit)/i.test(text);
/** @public used by tests via jiti */
export const key = (m: any) => `${m?.provider}/${m?.id}`;

export default function modelChain(pi: ExtensionAPI) {
	registerMessageRenderer(pi, "pix-model-chain", (m: any, _options: any, theme: any) => new Text(theme.fg("dim", String(m.content)), 0, 0));
	// Nothing about the route is kept here: every request asks decide() again from the shared files (route-decide.ts, route-log.ts).
	// A session keeps only its request in flight.
	let effective: any, registry: any;
	let active: { token: string; modelKey: string } | undefined, hops = 0, quiet = 0;
	// The last failed request of this turn: its transcript entry, and whether it taught the route anything.
	let failed: { id: string; modelKey: string; learned: number; output: boolean } | undefined;
	const drop = () => { if (active) finishDispatch(active.token); active = undefined; };
	let session = "", scope: any;
	const now = () => current({ home: home(), models: config(undefined, scope).models, accounts: evidence(), seats: seats(), session: session ?? "", pin: pins(), find: (p, id) => registry.find(p, id) });

	pi.events?.on("pix:auto-model:query", (q: any) => { q.model = effective; });
	pi.registerVirtualModel?.({ provider: "pix-auto", id: "auto", name: "Auto", contextWindow: contextLimit(), thinkingLevels: ["off", "low", "medium", "high"],
		route(request, ctx) {
			registry = ctx.modelRegistry; scope = ctx; session = ctx.sessionManager?.getSessionId?.() ?? "";
			const d = now(), [provider, id] = d.model.split("/");
			// An earlier request of this session may still be in flight (a side question, /btw): its allowance stays open so
			// its late report is kept; only the newest one is `active`.
			// This request's accounts; the provider plugin finds them by session and model (core/auto-dispatch.ts).
			const routing = openRequest(d.model, d.accounts, d.family, session || undefined, { home: home() });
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
		try { registry = ctx.modelRegistry; scope = ctx; session = ctx.sessionManager?.getSessionId?.() ?? ""; const [provider, id] = now().model.split("/"); effective = capContext(ctx.modelRegistry.find(provider!, id!)); } catch { /* no route now: plain "Auto" */ }
	});
	pi.on("before_agent_start", () => { hops = 0; quiet = 0; failed = undefined; drop(); });
	// What a request's accounts answered went to the shared log the moment the provider reported it (route-log.ts openRequest),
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
		if (was.output || hops >= config(undefined, scope).models.length * evidence().length) return;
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
