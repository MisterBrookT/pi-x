import { splitModelKey } from "./model-key.ts";
import { registerRenderer } from "../shared/message-renderer.ts";
import { Text } from "@earendil-works/pi-tui";
import type { AgentBeforeSettleEvent, ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { pluginEligibility } from "../shared/model-scope.ts";
import { interval } from "../shared/timers.ts";
import { isAuto } from "../shared/auto-model.ts";
import { PROVIDERS, bareModelStart, bothNames, currentKey } from "../shared/provider-ids.ts";
import { MODEL_NOTE, childRole, sessionRole } from "../shared/session-role.ts";
import { decide, familyOf, live, type Model } from "./route-decide.ts";
import { entryFor, listed, readRoleModels, resolveEntry, roleList, setModelUsable } from "../shared/role-models.ts";
import { dataDir } from "./store.ts";
import { current, evidence, readEvents, record, reportAnswer, seats } from "./route-log.ts";
import { AGY_PROVIDER, agyRequest } from "./agy-tools.ts";
import { AGY_ACCOUNT, agyOutcome, agyUsage } from "./agy.ts";
import { currentUsage } from "./accounts.ts";
import { routingSpec } from "./routing-spec.ts";
export { evidence };
import { waitForNewestCheck } from "./start-login-race.ts";
import { contextLimit, capAtRegistration, capContext, installContextCap, overLimit, refresh } from "./context-cap.ts";
export { capContext };

const home = dataDir;
/** A session with no role (or role "pi") is a plain session. */
const PLAIN_ROLE = "plain";
type Ref = { provider: string; id: string };
/** Rule 2: models grouped by provider, providers in order of first appearance, each group in list order. */
const byProvider = (models: Model[]): Model[] => [...new Set(models.map(m => m.family))].flatMap(f => models.filter(m => m.family === f));

/** Auto uses the configured role's order (provider groups keep their established priority).
 * `catalog` is the available, scoped catalogue, not the full registry. */
export function config(catalog: readonly Ref[] = [], role = PLAIN_ROLE): { chain: string[]; models: Model[]; notice?: string; skipped: string[] } {
	const { table, error } = readRoleModels();
	const keys = [...new Set((table[role] ?? []).map(m => listed(resolveEntry(m, catalog), catalog)).map(m => `${m.provider}/${m.id}`))].filter(k => !isAuto(k));
	const available = new Set(catalog.map(m => `${m.provider}/${m.id}`));
	const skipped = keys.filter(k => !familyOf(k) || !available.has(k));
	const models = byProvider(keys.filter(k => !skipped.includes(k)).map(k => ({ model: k, family: familyOf(k)! })));
	const notice = error ?? (!models.length ? `Auto: no eligible model in role ${role}; check models.yaml and Pi enabledModels.` : undefined);
	return { chain: models.map(m => m.model), models, skipped, ...(notice ? { notice } : {}) };
}

/** The one rule for a role entry (shared/role-models.ts pickForRole): usable when decide() finds it an account now. A model
 * no account layer sends is always usable (Pi's own error says otherwise). */
function warnPicked(ui: { notify?: (text: string, kind: "warning") => void } | undefined, m: { role?: string; stopReason?: string; errorMessage?: string }) {
	if (m.role === "assistant" && m.stopReason === "error" && limited(m.errorMessage ?? "")) ui?.notify?.("Selected model unavailable. Pick Auto for cross-model fallback; your current selection was kept.", "warning");
}

function modelUsable(m: Ref, now = Date.now()): boolean {
	const k = `${m.provider}/${m.id}`, family = familyOf(k);
	if (!family) return true;
	return !!decide([{ model: k, family }], evidence(now), readEvents(home(), now), now, [], "", routingSpec());
}
/** Why a model cannot run now: "login refused (dmind)", "limit reached (own)", one part for each account that is out. */
function whyOut(model: string, now = Date.now()): string {
	const accounts = evidence(now), family = familyOf(model), mine = new Set(accounts.filter(a => a.family === family).map(a => a.id));
	const out = live(readEvents(home(), now), accounts, now).filter(e => mine.has(e.account) && (e.scope === "account" || e.model === currentKey(model)));
	return [...new Set(out.map(e => `${e.kind === "auth" ? "login refused" : "limit reached"} (${e.account})`))].join(", ");
}
/** The role entry's :thinking for a routed model; undefined = none set (the session's level applies). */
const autoThinking = (model: string, role: string) => { const [provider, id] = splitModelKey(model); return entryFor(roleList(role), { provider: provider!, id: id! })?.thinking; };
export const limited = (text: string) => /\b429\b|rate.?limit|quota.{0,30}(exhaust|exceed)|resource.?exhausted|usage limit|no Claude account ready|account.{0,30}left\s*[=:]\s*0\b|insufficient.{0,10}(balance|credit)/i.test(text);
/** @public used by tests via jiti */
export const key = (m: any) => `${m?.provider}/${m?.id}`;

/** brook 12-21: agy (antigravity-acp) has no account layer: Auto reports its quota answer for it. */
function reportAgy(modelKey: string, errorMessage: string | undefined, session: string): void {
	if (familyOf(modelKey) !== "google") return;
	const o = agyOutcome(errorMessage ?? "", currentUsage(agyUsage()).u);
	if (o) reportAnswer(modelKey, "google", session, AGY_ACCOUNT, o);
}

/** brook 12-20: a role session on agy reports its quota answer too, so the role's re-pick sees the limit. */
function reportPicked(ctx: { model?: Ref; sessionManager?: { getSessionId?: () => string } }, m: { role?: string; stopReason?: string; errorMessage?: string }): void {
	if (!ctx.model || isAuto(ctx.model) || m.role !== "assistant" || m.stopReason !== "error") return;
	reportAgy(`${ctx.model.provider}/${ctx.model.id}`, m.errorMessage, ctx.sessionManager?.getSessionId?.() ?? "");
}

// Pi omits the failed entry before retry sleep. Escape ends that sleep with outcome "error".
function canRetry(e: AgentBeforeSettleEvent, id: string, signal?: AbortSignal): boolean {
	return !signal?.aborted && e.outcome === "error" && (!e.context || e.context.contextEntries.some(x => x.sourceEntry.id === id && x.messages.length));
}

export default function modelChain(pi: ExtensionAPI, { followMs = 10_000 }: { followMs?: number } = {}) {
	setModelUsable(m => modelUsable(m));
	// A bare Pi stand-in (tests) may have no renderer registry.
	if (typeof pi.registerMessageRenderer === "function") registerRenderer(pi, "phi-model-chain", (m: any, _options: any, theme: any) => new Text(theme.fg("dim", String(m.content)), 0, 0));
	// Nothing about the route is kept here: every request asks decide() again from the shared files (route-decide.ts, route-log.ts).
	// A session keeps only its request in flight.
	let effective: any, registry: any;
	let scopeContext: { scopedModels?: readonly { model: Ref }[] } | undefined;
	const eligible = async (): Promise<Ref[]> => {
		const resolved = await pluginEligibility(registry, scopeContext?.scopedModels);
		const problem = resolved.scope.error ?? resolved.diagnostics.map(d => d.message).join("; ");
		if (problem && problem !== saidScope) ui?.notify?.(problem, "info");
		saidScope = problem;
		return resolved.models;
	};
	let saidScope: string | undefined;
	// Auto is the model layer only (brook 12-09 "two layers"): it names a model and nothing else. Which account sends it is
	// the provider's account layer, the same path as a picked model (route-log.ts accountOrder). Only the newest request's
	// model and start time are kept, to read afterwards what the account layer logged for it.
	let active: { at: number; modelKey: string } | undefined, hops = 0, quiet = 0;
	// The last failed request of this turn: its transcript entry, and whether it taught the route anything.
	let failed: { id: string; modelKey: string; learned: number; output: boolean } | undefined;
	const drop = () => { active = undefined; };
	// The parent reads these from a subagent's session file (subagents/model-note.ts).
	const inChild = process.env.PI_SUBAGENT_CHILD === "1";
	let using: string | undefined;
	/** `why` is for a model that is not out by the log: its request failed, or an earlier one of the list works again. */
	const noteMove = (from: string | undefined, to: string, why: string) => {
		using = to;
		if (inChild && from && from !== to) pi.appendEntry(MODEL_NOTE, { to, text: `moved from ${splitModelKey(from)[1]} to ${splitModelKey(to)[1]}: ${whyOut(from) || why}` });
	};
	/** A child given a model ends on its error, which often does not say whose login it was. */
	const noteRefused = (model: Ref | undefined, m: { role?: string; stopReason?: string }) => {
		if (inChild && model && m.role === "assistant" && m.stopReason === "error" && !modelUsable(model)) pi.appendEntry(MODEL_NOTE, { text: `${model.id}: ${whyOut(key(model)) || "no account ready"}` });
	};
	let session = "", role = PLAIN_ROLE;
	// The role this process started with, read before the agents extension removes PHI_AGENT.
	const startRole = process.env.PHI_AGENT, helper = childRole();
	type RoleCtx = { sessionManager?: { getEntries?: () => readonly object[] } };
	/** The session's role list Auto routes over: a helper's own role (a fork also holds its parent's entry), else its phi-agent entry, else its start role; none or "pi" is plain. */
	const roleOf = (ctx: RoleCtx) => { const r = helper ?? sessionRole((ctx.sessionManager?.getEntries?.() ?? []) as Parameters<typeof sessionRole>[0], startRole); return r && r !== "pi" ? r : PLAIN_ROLE; };
	// Rule 5: an empty or Auto-only scope is said once per change, not on every request.
	let said: string | undefined, toldSkipped = false;
	const tellSkipped = (ctx: { modelRegistry?: { getAll?: () => Ref[] }; ui?: Ui }) => {
		const s = toldSkipped ? [] : config(ctx.modelRegistry?.getAll?.(), role).skipped;
		if (s.length) { toldSkipped = true; ctx.ui?.notify?.(`Auto skips models.yaml ${role} entries it cannot route: ${s.join(", ")}`, "info"); }
	};
	type Ui = { notify?: (text: string, kind: "info") => void } | undefined;
	const autoModels = async (ui?: Ui) => { const c = config(await eligible(), role); if (c.notice !== said) { said = c.notice; if (c.notice) ui?.notify?.(c.notice, "info"); } return c.models; };
	let ui: Ui;
	/** Every model brook can pick now, for the stop message. */
	const pickable = async (): Promise<Model[]> => (await eligible()).flatMap(m => { const model = `${m.provider}/${m.id}`, family = familyOf(model); return family ? [{ model, family }] : []; });
	const now = async (recheck = true) => current({ home: home(), models: await autoModels(ui), known: await pickable(), spec: routingSpec(), ask: { parent: process.env.PI_SUBAGENT_PARENT_SESSION }, accounts: evidence(), seats: seats(), session: session ?? "", recheck, find: (p, id) => registry.find(p, id) });
	/** brook 12-21 (#151): idle footers read `Auto: Sol 6.2` while the route was on Fable. Auto's model is re-decided while
	 * idle too; a change is said on the bus, so the footer repaints and the hub's next heartbeat carries it. No request is sent. */
	const follow = async (recheck = true) => {
		const [provider, id] = splitModelKey((await now(recheck)).model);
		if (effective && key(effective) === `${provider}/${id}`) return;
		effective = capContext(registry.find(provider!, id!));
		pi.events?.emit("phi:auto-model:changed", { model: effective });
	};
	let idleCtx: { model?: Ref; isIdle?: () => boolean } | undefined;

	// The footer reads the routed entry's level here too: only this file knows the session's role.
	pi.events?.on("phi:auto-model:query", (q: any) => { q.model = effective; if (effective) q.thinking = autoThinking(key(effective), role); });
	capAtRegistration();
	waitForNewestCheck();
	// Both provider names are registered when a session opens, so one saved on either resumes as Auto (without its name Pi
	// silently takes the last real model). session_start then drops the name this session does not use: one Auto in the list.
	// `pi --list-models` opens no session, so nothing would drop the second name there: it gets the current one only. So does
	// `pi --model auto`, which Pi refuses when two providers have the id.
	const names = bareModelStart(pi) || process.argv.includes("--list-models") ? [PROVIDERS.auto.current] : bothNames(PROVIDERS.auto.current);
	for (const provider of names) pi.registerVirtualModel?.({ provider, id: "auto", name: "Auto", contextWindow: contextLimit(), thinkingLevels: ["off", "low", "medium", "high"],
		async route(request, ctx) {
			registry = ctx.modelRegistry; ui = ctx.ui; session = ctx.sessionManager?.getSessionId?.() ?? ""; role = roleOf(ctx);
			const d = await now(), [provider, id] = splitModelKey(d.model);
			active = { at: Date.now(), modelKey: d.model };
			const found = ctx.modelRegistry.find(provider!, id!); effective = found && capContext(found);
			// brook 12-21: each role entry's own :thinking (neon:high -> fable:medium ...), else the session's level.
			return { model: effective, thinkingLevel: autoThinking(d.model, role) ?? request.thinkingLevel, state: { effective: key(effective) } };
		},
	});
	// brook 11-12 "dont lock, i can select other model": nothing here changes the session's model. Pi keeps it on resume and
	// reload, a pick (/model, Ctrl+P) stays, and a failure on a picked model never touches Auto's route.
	// The session's model object may carry an older cap: it was lowered in place, or picked from the startup model list
	// (Ctrl+P), whose objects were built under the old cap (brook 11-14: Opus picked by hand still read 200k). Take the
	// catalog's value at start and on every pick.
	const fresh = (m: any, registry?: any) => { refresh(m, registry); };

	pi.on("model_select", (e, ctx) => { fresh(e.model, ctx.modelRegistry); });
	// Input runs before Pi's direct-model preflight; before_agent_start runs after it.
	pi.on("input", (_e, ctx) => { fresh(ctx.model, ctx.modelRegistry); });
	// brook 11-14 "the footer still shows 200k, seems reload changed something": the two panes that kept working on Opus
	// read 200k after the reload while idle ones read 220k, so something hands the session a model object with the old
	// window during a turn. Whatever does it, the session's own model is set back to the cap at every turn edge, so the
	// footer and the compaction check (both read ctx.model) always see CONTEXT_LIMIT.
	for (const ev of ["turn_start", "turn_end", "message_end", "agent_end"] as const) pi.on(ev as any, (_e: any, ctx: any) => { fresh(ctx?.model, ctx?.modelRegistry); });

	pi.on("session_start", async (_e, ctx) => {
		const used = isAuto(ctx.model) ? ctx.model!.provider : PROVIDERS.auto.current;
		for (const name of bothNames(used)) if (name !== used) pi.unregisterVirtualModel?.(name, "auto");
		// Already in place since Auto was registered (capAtRegistration); this is the check, and the fallback if Pi changes shape.
		const wrapped = installContextCap(ctx.modelRegistry);
		// The session's own model object may still carry an older cap (it was lowered in place): take the catalog's value.
		fresh(ctx.model, ctx.modelRegistry);
		const over = overLimit(ctx.modelRegistry);
		if (!wrapped || over.length) ctx.ui?.notify?.(`Context cap not applied: ${wrapped ? over.slice(0, 3).join(", ") : "Pi model catalog shape changed"}`, "warning");
		// brook 11-13 "current footer only show auto instead of auto(fable5-2)": after a start or reload no request has been
		// routed yet, so the footer had no model to name until the next answer. Ask decide once here.
		// A scoped model Auto cannot route is said once per session, never dropped silently.
		role = roleOf(ctx);
		scopeContext = ctx;
		tellSkipped(ctx);
		try { registry = ctx.modelRegistry; ui = ctx.ui; session = ctx.sessionManager?.getSessionId?.() ?? ""; const [provider, id] = splitModelKey((await now()).model); const found = ctx.modelRegistry.find(provider!, id!); effective = found && capContext(found); } catch { /* no route now: plain "Auto" */ }
		idleCtx = ctx;
		// Idle only: a turn already routes each request. No usage recheck from here (no network on a timer).
		interval("auto-route-follow", () => { const c = idleCtx; if (c && registry && isAuto(c.model) && c.isIdle?.() !== false) void follow(false).catch(() => { /* no route now: keep the label */ }); }, followMs, pi);
	});
	// brook 12-21: an agy request with no tools while the session has some never runs (agy-tools.ts). The refusal is a
	// one-minute model limit for Neon, so Auto's failover below moves to the next model; a picked agy model shows the error.
	const agySeen = new Set<string>();
	const agyModel = (ctx: { model?: Ref }) => ctx.model?.provider === AGY_PROVIDER ? key(ctx.model) : isAuto(ctx.model) ? active?.modelKey : undefined;
	pi.on("before_provider_request", (e, ctx) => {
		const m = agyModel(ctx);
		if (!m?.startsWith(`${AGY_PROVIDER}/`)) return;
		const sid = ctx.sessionManager?.getSessionId?.() ?? "", first = !agySeen.has(sid); agySeen.add(sid);
		return agyRequest(e.payload, { session: sid, active: pi.getActiveTools?.()?.length ?? 0, first,
			onRefuse: () => record(home(), m, AGY_ACCOUNT, { kind: "limit", scope: "model", reset: Date.now() + 60_000 }) });
	});
	pi.on("before_agent_start", () => { hops = 0; quiet = 0; failed = undefined; drop(); });
	// What a request's accounts answered went to the shared log the moment the provider reported it (route-log.ts reportAnswer),
	// so a limit on the first account is remembered even when the second one answered, whatever the final error text says.
	pi.on("turn_end", (e, ctx) => {
		const m = e.message as any;
		reportPicked(ctx, m);
		if (!isAuto(ctx.model)) { noteRefused(ctx.model, m); return warnPicked(ctx.ui, m); }
		if (m.role !== "assistant") return;
		const was = active;
		active = undefined;
		// brook 12-21: agy (antigravity-acp) has no account layer of its own: its quota answer is reported here, the same
		// way phi-anthropic and phi-codex report theirs, so the limit holds until agy's reset and costs one request.
		if (m.stopReason === "error" && was) reportAgy(was.modelKey, m.errorMessage, session);
		const n = was ? readEvents(home()).filter(ev => ev.at >= was.at && ev.model === currentKey(was.modelKey)).length : 0;
		const output = Array.isArray(m.content) && m.content.some((c: any) => (c.type === "text" && c.text) || c.type === "toolCall");
		if (m.stopReason === "error" && was && (n || limited(m.errorMessage ?? ""))) failed = { id: e.messageEntryId, modelKey: was.modelKey, learned: n, output };
		else { failed = undefined; if (m.stopReason !== "error") { hops = 0; if (was) noteMove(using, was.modelKey, `${splitModelKey(was.modelKey)[1]} works again`); } }
	});
	// An error turn cannot continue inside the low-level loop: retry at final settlement, on whatever decide() says now.
	pi.on("agent_before_settle", async (e, ctx) => {
		const was = failed;
		failed = undefined;
		if (!isAuto(ctx.model) || !was || !registry || !canRetry(e, was.id, ctx.signal)) return;
		// Only an error before any output moves on, and one turn can never move more often than the rule has accounts.
		if (was.output || hops >= (await autoModels()).length * evidence().length) return;
		const notice = (content: string) => ({ type: "custom_message" as const, customType: "phi-model-chain", content, display: true });
		let next;
		try { next = await now(); }
		catch (error) { const text = String((error as Error).message); return /^(Auto stopped|Stopped):/.test(text) ? { entries: [notice(text)] } : void ctx.ui?.notify?.(text, "error"); }
		const edit = { type: "context_edit" as const, targetId: was.id, replacement: null };
		// Nothing was learned (no account answered with a limit): retry once, without a notice.
		if (!was.learned && next.model === was.modelKey) return quiet++ ? undefined : { entries: [edit], continue: true };
		hops++;
		noteMove(was.modelKey, next.model, "its request failed");
		const text = next.model === was.modelKey ? `Auto: another account on ${splitModelKey(next.model)[1]}` : `Auto switched to ${splitModelKey(next.model)[1]}`;
		// Omit just the failed assistant, never the user or any completed tool result. No prompt is sent again.
		return { entries: [edit, { type: "custom" as const, customType: "phi-model-route", data: { effective: next.model } }, notice(text)], continue: true };
	});
	pi.events?.on("pi-extensions:context-cap:query", (query: unknown) => {
		if (query && typeof query === "object") (query as { version?: number }).version = 1;
	});
}
