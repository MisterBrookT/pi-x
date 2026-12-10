import { registerMessageRenderer } from "../core/shown-renderers.ts";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Text } from "@earendil-works/pi-tui";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { AUTO_KEY } from "../core/model-auto.ts";
import { autoModels, type Model } from "./route-decide.ts";
import { current, evidence, readEvents, seats } from "./route-log.ts";
import { routingSpec } from "./routing-spec.ts";
export { evidence };
import { contextLimit, capContext, installContextCap, loadScope, overLimit, refresh, scopeFresh } from "./context-cap.ts";
import { modelSync } from "./model-sync.ts";
export { capContext };

export const DEFAULT_CHAIN = autoModels().map(s => s.model);
const home = () => process.env.PHI_HOME ?? join(homedir(), ".phi");

/** Auto's model order (brook 12-06): config.json routing.provider.auto_order, each provider as its role model. No per-session list. */
export function config(): { chain: string[]; models: Model[] } {
	const models = autoModels(routingSpec());
	return { chain: models.map(m => m.model), models };
}
export const limited = (text: string) => /\b429\b|rate.?limit|quota.{0,30}(exhaust|exceed)|usage limit|no Claude account ready|account.{0,30}left\s*[=:]\s*0\b|insufficient.{0,10}(balance|credit)/i.test(text);
/** @public used by tests via jiti */
export const key = (m: any) => `${m?.provider}/${m?.id}`;

export default function modelChain(pi: ExtensionAPI) {
	registerMessageRenderer(pi, "phi-model-chain", (m: any, _options: any, theme: any) => new Text(theme.fg("dim", String(m.content)), 0, 0));
	// Nothing about the route is kept here: every request asks decide() again from the shared files (route-decide.ts, route-log.ts).
	// A session keeps only its request in flight.
	let effective: any, registry: any;
	// Auto is the model layer only (brook 12-09 "two layers"): it names a model and nothing else. Which account sends it is
	// the provider's account layer, the same path as a picked model (route-log.ts accountOrder). Only the newest request's
	// model and start time are kept, to read afterwards what the account layer logged for it.
	let active: { at: number; modelKey: string } | undefined, hops = 0, quiet = 0;
	// The last failed request of this turn: its transcript entry, and whether it taught the route anything.
	let failed: { id: string; modelKey: string; learned: number; output: boolean } | undefined;
	const drop = () => { active = undefined; };
	let session = "";
	const now = () => current({ home: home(), models: config().models, spec: routingSpec(), ask: { parent: process.env.PI_SUBAGENT_PARENT_SESSION }, accounts: evidence(), seats: seats(), session: session ?? "", find: (p, id) => registry.find(p, id) });

	pi.events?.on("phi:auto-model:query", (q: any) => { q.model = effective; });
	pi.registerVirtualModel?.({ provider: "phi-auto", id: "auto", name: "Auto", contextWindow: contextLimit(), thinkingLevels: ["off", "low", "medium", "high"],
		route(request, ctx) {
			registry = ctx.modelRegistry; session = ctx.sessionManager?.getSessionId?.() ?? "";
			const d = now(), [provider, id] = d.model.split("/");
			active = { at: Date.now(), modelKey: d.model };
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
	for (const ev of ["turn_start", "turn_end", "message_end", "agent_end"] as const) pi.on(ev as any, (_e: any, ctx: any) => { scopeFresh(); fresh(ctx?.model, ctx?.modelRegistry); });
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
		try { registry = ctx.modelRegistry; session = ctx.sessionManager?.getSessionId?.() ?? ""; const [provider, id] = now().model.split("/"); effective = capContext(ctx.modelRegistry.find(provider!, id!)); } catch { /* no route now: plain "Auto" */ }
	});
	pi.on("before_agent_start", () => { hops = 0; quiet = 0; failed = undefined; drop(); });
	// What a request's accounts answered went to the shared log the moment the provider reported it (route-log.ts reportAnswer),
	// so a limit on the first account is remembered even when the second one answered, whatever the final error text says.
	pi.on("turn_end", (e, ctx) => {
		const m = e.message as any;
		if (key(ctx.model) !== AUTO_KEY || m.role !== "assistant") return;
		const was = active;
		active = undefined;
		const n = was ? readEvents(home()).filter(ev => ev.at >= was.at && ev.model === was.modelKey).length : 0;
		const output = Array.isArray(m.content) && m.content.some((c: any) => (c.type === "text" && c.text) || c.type === "toolCall");
		if (m.stopReason === "error" && was && (n || limited(m.errorMessage ?? ""))) failed = { id: e.messageEntryId, modelKey: was.modelKey, learned: n, output };
		else { failed = undefined; if (m.stopReason !== "error") hops = 0; }
	});
	// An error turn cannot continue inside the low-level loop: retry at final settlement, on whatever decide() says now.
	pi.on("agent_before_settle", (e, ctx) => {
		if (key(ctx.model) !== AUTO_KEY || e.outcome !== "error" || !failed || !registry) return;
		const was = failed;
		failed = undefined;
		// Only an error before any output moves on, and one turn can never move more often than the rule has accounts.
		if (was.output || hops >= config().models.length * evidence().length) return;
		const notice = (content: string) => ({ type: "custom_message" as const, customType: "phi-model-chain", content, display: true });
		let next;
		try { next = now(); }
		catch (error) { const text = String((error as Error).message); return /^(Auto stopped|Stopped):/.test(text) ? { entries: [notice(text)] } : void ctx.ui?.notify?.(text, "error"); }
		const edit = { type: "context_edit" as const, targetId: was.id, replacement: null };
		// Nothing was learned (no account answered with a limit): retry once, without a notice.
		if (!was.learned && next.model === was.modelKey) return quiet++ ? undefined : { entries: [edit], continue: true };
		hops++;
		const text = next.model === was.modelKey ? `Auto: another account on ${next.model.split("/")[1]}` : `Auto switched to ${next.model.split("/")[1]}`;
		// Omit just the failed assistant, never the user or any completed tool result. No prompt is sent again.
		return { entries: [edit, { type: "custom" as const, customType: "phi-model-route", data: { effective: next.model } }, notice(text)], continue: true };
	});
}
