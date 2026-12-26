// brook 12-19 (/model roles tab): Pi's /model with a third scope, `roles`, and roles that apply in place.
// - The editor (plugins/editor) hands `/model`, `/model <term>` and Ctrl+L (app.model.select) here through pi.events
//   `phi:model-selector:open`; with this plugin off they stay Pi's.
// - all / scoped: Pi's selector code. Enter = pi.setModel for this session (Pi: session.setModel persist false);
//   Ctrl+S = the same plus Pi's default in settings.json through Pi's SettingsManager (Pi: persist true). Differences from
//   Pi: the status line is a notify, and the running Pi's in-memory default updates at its next start.
// - roles: models.yaml through the one writer (shared/role-models.ts); a save stamps models-apply.json and every live
//   session of that role switches (apply.ts). Ctrl+R in all/scoped = follow role (clear this session's own pick).
import { getAgentDir, SettingsManager, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { modelScope, pluginEligibility } from "../shared/model-scope.ts";
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { bindRoleHome, clearRole, defaultList, readRoleModels, setRole, type RoleModel } from "../shared/role-models.ts";
import { currentKey, currentProvider, sameProvider } from "../shared/provider-ids.ts";
import { hostServices } from "../shared/host-services.ts";
import { interval } from "../shared/timers.ts";
import { RoleApplier } from "./apply.ts";
import { RolesModelSelector, type Paint } from "./selector.ts";
import { rolesOf, RolesState, type ModelInfo } from "./state.ts";
import { seenFile } from "./seen.ts";

const APPLY_TICK_MS = 5_000;
export const OPEN_EVENT = "phi:model-selector:open";
export interface OpenRequest { search?: string; handled?: boolean }

type Model = NonNullable<ExtensionContext["model"]>;
interface Runtime { getAvailableSnapshot(): readonly Model[]; getModels?(): readonly Model[]; getModel(p: string, id: string): Model | undefined; refresh(o?: unknown): Promise<unknown>; getError(): string | undefined; hasConfiguredAuth?(p: string): boolean }

/** Pi's ModelRuntime behind ctx.modelRegistry (a facade over it); a stand-in from the registry when it is not reachable. */
function runtimeOf(ctx: ExtensionContext): Runtime {
	const reg = ctx.modelRegistry as unknown as { runtime?: Runtime; getAvailable(): Model[]; getAll(): Model[]; find(p: string, id: string): Model | undefined; refresh(o?: unknown): Promise<unknown>; getError(): string | undefined };
	if (reg.runtime?.getAvailableSnapshot) return reg.runtime;
	return { getAvailableSnapshot: () => reg.getAvailable(), getModels: () => reg.getAll(), getModel: (p, id) => reg.find(p, id), refresh: o => reg.refresh(o), getError: () => reg.getError() };
}

/** Every model with whether its provider is signed in. */
function modelInfos(ctx: ExtensionContext, allowed: readonly { provider: string; id: string }[]): ModelInfo[] {
	const reg = ctx.modelRegistry as unknown as { getAll(): Model[]; getAvailable(): Model[] };
	const available = reg.getAvailable();
	const signed = new Set(available.map(m => `${m.provider}/${m.id}`));
	const eligible = new Set(allowed.map(m => `${m.provider}/${m.id}`));
	// A provider's other name resolves but is not offered: each model once, under the current name.
	const all = reg.getAll(), keys = new Set(all.map(m => `${m.provider}/${m.id}`));
	return all.filter(m => m.provider === currentProvider(m.provider) || !keys.has(currentKey(`${m.provider}/${m.id}`))).map(m => ({ provider: m.provider, id: m.id, name: m.name, signed: signed.has(`${m.provider}/${m.id}`), eligible: eligible.has(`${m.provider}/${m.id}`) }));
}


/** brook 12-19 (page picker): phi's page has no Pi registry, so each session writes what it sees (models and signed-in) for
 * scripts/model-roles.mjs. Written at start and when /model opens; atomic. */
export async function writeSeen(ctx: ExtensionContext) {
	try {
		const sid = ctx.sessionManager.getSessionId();
		if (!/^[\w-]{1,80}$/.test(sid)) return;
		const f = seenFile(sid);
		const scope = JSON.stringify(modelScope(undefined, []));
		const { models } = await pluginEligibility(ctx.modelRegistry, ctx.scopedModels);
		if (scope !== JSON.stringify(modelScope(undefined, []))) return;
		mkdirSync(dirname(f), { recursive: true });
		writeFileSync(`${f}.${process.pid}.tmp`, JSON.stringify({ at: Date.now(), models: modelInfos(ctx, models), scope }));
		renameSync(`${f}.${process.pid}.tmp`, f);
	} catch { /* the page falls back to Pi's built-in registry */ }
}

/** Pi's /model <term>: an exact `provider/id` or id sets the model at once; anything else opens the selector searching it. */
function exactMatch(term: string, models: readonly Model[]): Model | undefined {
	const t = currentKey(term.toLowerCase());
	const hits = models.filter(m => currentKey(`${m.provider}/${m.id}`).toLowerCase() === t || m.id.toLowerCase() === t);
	return hits.length === 1 || new Set(hits.map(m => m.provider)).size === 1 ? hits[0] : undefined;
}

export default function modelRoles(pi: ExtensionAPI, opts: { tickMs?: number; settings?: () => SettingsManager } = {}) {
	bindRoleHome(() => hostServices(pi).phiHome?.());
	const applier = new RoleApplier(pi);
	let last: ExtensionContext | undefined;
	const settings = opts.settings ?? (() => SettingsManager.create(last?.cwd ?? process.cwd(), getAgentDir()));

	const select = async (ctx: ExtensionContext, model: Model, persist: boolean) => {
		try {
			if (!(await pi.setModel(model))) throw new Error(`No API key for ${model.provider}/${model.id}`);
			if (persist) { const s = settings(); s.setDefaultModelAndProvider(model.provider, model.id); await s.flush(); }
			ctx.ui.notify(persist ? `Default model: ${model.provider}/${model.id}` : `Model: ${model.id}`, "info");
		} catch (e) { ctx.ui.notify(e instanceof Error ? e.message : String(e), "error"); }
	};

	const open = async (ctx: ExtensionContext, search?: string) => {
		const rt = runtimeOf(ctx);
		const scoped = (ctx as { scopedModels?: readonly { model: Model; thinkingLevel?: string }[] }).scopedModels ?? [];
		const { scope, models: eligible } = await pluginEligibility(ctx.modelRegistry, scoped);
		if (scope.error) ctx.ui.notify(scope.error, "error");
		else if (scope.patterns !== undefined && !eligible.length) ctx.ui.notify("Pi model scope contains no available models. All and your current selection are unchanged.", "warning");
		if (search) {
			const hit = exactMatch(search, eligible);
			if (hit) return select(ctx, hit, false);
		}
		const { table, error } = readRoleModels();
		if (error) ctx.ui.notify(error, "error");
		await writeSeen(ctx);
		const st = new RolesState(table, rolesOf(table), modelInfos(ctx, eligible), defaultList);
		const s = pi.getSettings() as { defaultProvider?: string; defaultModel?: string };
		const def = s.defaultProvider && s.defaultModel ? { provider: s.defaultProvider, id: s.defaultModel } : undefined;
		const followable = applier.overridden(ctx);
		let after: (() => Promise<unknown>) | undefined;
		await ctx.ui.custom<void>((tui, theme, _kb, done) => new RolesModelSelector({
			state: st,
			paint: theme as unknown as Paint,
			save: (role: string, list: RoleModel[] | null) => {
				try {
				const same = (e: { provider: string; id: string }, m: RoleModel) => sameProvider(e.provider, m.provider) && e.id === m.id;
				const invalid = list?.find(m => !eligible.some(e => same(e, m)) && !table[role]?.some(e => same(e, m)));
				if (invalid) throw new Error(`${invalid.provider}/${invalid.id} is outside the available Pi model scope`);
				if (list) setRole(role, list); else clearRole(role);
				return undefined;
			}
				catch (e) { return `Not saved: ${(e as Error).message}`; }
			},
			signIn: (provider: string) => { after = async () => ctx.ui.setEditorText(`/login ${provider}`); done(); },
			followRole: followable ? () => { after = async () => ctx.ui.notify(`Following role again: ${await applier.follow(ctx)}`, "info"); done(); } : undefined,
		}, tui as never, ctx.model as never, rt as never, scoped as never,
		(m: Model) => { after = () => select(ctx, m, false); done(); },
		() => done(),
		search,
		(m: Model) => { after = () => select(ctx, m, true); done(); },
		def as never));
		await after?.();
	};

	pi.events.on(OPEN_EVENT, (data) => {
		const req = data as OpenRequest;
		if (!last || last.mode !== "tui") return;
		req.handled = true;
		void open(last, req.search).catch((e: unknown) => last?.ui.notify(`model: ${(e as Error).message}`, "error"));
	});

	pi.on("session_start", (e, ctx) => { last = ctx; applier.start(ctx, (e as { reason?: string })?.reason); return writeSeen(ctx); });
	pi.on("model_select", (e) => { applier.onModelSelect(e.source); });

	// brook 12-20 "one model rule everywhere": a role session re-picks on a limit error at the same boundary Auto uses
	// (account/chain.ts): the failed assistant is dropped and the turn continues on the role's next usable entry. The limit
	// itself is in the shared log (the provider's account layer, or chain.ts for agy), so this costs one failed request.
	let failed: { id: string; output: boolean } | undefined, hops = 0;
	// brook 12-21 (tools live check): a limit already on record (another session hit it, or it was learned while idle) moves
	// the session before its next request, so it costs no failed request here; the same pick, at the turn start.
	pi.on("before_agent_start", async (_e, ctx) => { failed = undefined; hops = 0; await applier.repick(ctx, false).catch(() => undefined); });
	pi.on("turn_end", (e) => {
		const m = e.message as { role?: string; stopReason?: string; content?: unknown };
		if (m?.role !== "assistant") return;
		const output = Array.isArray(m.content) && m.content.some((c: { type?: string; text?: string }) => (c.type === "text" && c.text) || c.type === "toolCall");
		failed = m.stopReason === "error" ? { id: (e as { messageEntryId: string }).messageEntryId, output } : undefined;
	});
	pi.on("agent_before_settle", async (e, ctx) => {
		const was = failed;
		failed = undefined;
		if (e.outcome !== "error" || !was || was.output || hops >= 5 || ctx.signal?.aborted) return;
		// Escape during Pi's retry sleep leaves an error already omitted by Pi. Never restart it.
		if (e.context && !e.context.contextEntries.some(x => x.sourceEntry.id === was.id && x.messages.length)) return;
		const r = await applier.repick(ctx, false).catch(() => undefined);
		if (!r || ctx.signal?.aborted) return;
		hops++;
		return { entries: [{ type: "context_edit" as const, targetId: was.id, replacement: null },
			{ type: "custom_message" as const, customType: "phi-model-chain", content: `Role switched to ${r}`, display: true }], continue: true };
	});
	// After a reset the session returns to the earlier entry, at a turn boundary (agent_end) or idle (the tick).
	pi.on("agent_end", async (_e, ctx) => { last = ctx; await applier.check(ctx, true); await applier.repick(ctx, true).catch(() => {}); });
	let ticks = 0;
	interval("model-roles-apply", () => {
		if (!last) return;
		void applier.check(last).catch(() => {});
		if (++ticks % 12 === 0 && last.isIdle()) void applier.repick(last, true).catch(() => {});
	}, opts.tickMs ?? APPLY_TICK_MS, pi);

	return { applier, open: (ctx: ExtensionContext, search?: string) => open(ctx, search) };
}
