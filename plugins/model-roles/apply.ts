import { filterModelScope, modelScope } from "../shared/model-scope.ts";
// brook 12-19 (/model roles tab): a save applies in place. The writer (shared/role-models.ts) stamps models-apply.json
// {roles: {role: at}}; each session checks its own role's time at agent_end and on a 5 s tick and applies once per `at`:
// pi.setModel(the first signed-in entry) + pi.setThinkingLevel, now when idle, at turn end when busy. A session's own pick
// (/model, Ctrl+P: a model_select not made by a role apply) wins over its role until `follow role` clears it.
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

/** The session's entries, read again only when its leaf moves (a render or a tick may ask often). Pi's own session manager,
 * no Phi host: the footer's memo (core/session-cache.ts) does the same under Phi. */
type Entries = ReturnType<ExtensionContext["sessionManager"]["getEntries"]>;
const memo = new WeakMap<object, { leaf: unknown; value: Entries }>();
function sessionEntries(ctx: ExtensionContext): Entries {
	const sm = ctx.sessionManager, leaf = sm.getLeafId(), hit = memo.get(sm);
	if (hit && hit.leaf === leaf) return hit.value;
	const value = sm.getEntries();
	memo.set(sm, { leaf, value });
	return value;
}
import { fallbackForPinned, isRoleApply, launchModelPinned, pickForRole, readApplyStamp, roleList, withRoleApply } from "../shared/role-models.ts";

const OVERRIDE_ENTRY = "phi-model-override";
const AGENT_ENTRY = "phi-agent";

const customs = (ctx: ExtensionContext, type: string) =>
	sessionEntries(ctx).filter(e => e.type === "custom" && (e as { customType?: string }).customType === type) as { data?: Record<string, unknown> }[];

/** The models.yaml key of this session: its phi-agent role (pi = plain), plain pi = `plain`. */
function sessionRole(ctx: ExtensionContext): string {
	const role = customs(ctx, AGENT_ENTRY).at(-1)?.data?.role;
	return typeof role === "string" && role && role !== "pi" ? role : "plain";
}

const indexIn = (list: { provider: string; id: string }[], m: { provider: string; id: string }) => list.findIndex(x => x.provider === m.provider && x.id === m.id);

export class RoleApplier {
	private seen = 0;
	private override: boolean | undefined;
	private preferred?: { provider: string; id: string };
	private fallback?: { provider: string; id: string };
	private readonly pi: ExtensionAPI;
	constructor(pi: ExtensionAPI) { this.pi = pi; }

	/** Start: the current stamp is already in effect for this session (its role was taken from the file). */
	start(ctx: ExtensionContext, reason?: string) {
		this.seen = readApplyStamp(sessionRole(ctx))?.at ?? 0;
		const last = customs(ctx, OVERRIDE_ENTRY).at(-1)?.data?.on;
		this.override = typeof last === "boolean" ? last : false;
		this.preferred = this.override && ctx.model ? { provider: ctx.model.provider, id: ctx.model.id } : undefined;
		// brook 12-21: `pi --model X` at launch is a pin, like /model (agents/index.ts does not take the role model then).
		if (reason === "startup" && launchModelPinned() && !sessionEntries(ctx).some(e => e.type === "message")) this.setOverride(true);
	}

	overridden(ctx?: ExtensionContext): boolean {
		if (this.override === undefined && ctx) this.start(ctx);
		return !!this.override;
	}

	private setOverride(on: boolean) {
		if (this.override === on) return;
		this.override = on;
		this.pi.appendEntry(OVERRIDE_ENTRY, { on });
	}

	/** model_select: a pick that is not a role apply is the session's own; it wins until cleared. */
	onModelSelect(source: string, model?: { provider: string; id: string }) {
		if (source === "restore" || isRoleApply()) return;
		this.setOverride(true);
		if (model) this.preferred = { provider: model.provider, id: model.id };
	}

	/** Apply the role's list to this session now. Returns the entry applied, or an error. */
	async applyRole(ctx: ExtensionContext): Promise<string> {
		const role = sessionRole(ctx);
		const reg = ctx.modelRegistry as { getAvailable?: () => { provider: string; id: string }[]; getAll: () => { provider: string; id: string }[] };
		const pick = pickForRole(role, filterModelScope(reg.getAvailable?.() ?? reg.getAll(), modelScope(), ctx.scopedModels));
		const model = pick && ctx.modelRegistry.find(pick.provider, pick.id);
		if (!pick || !model) return `no signed-in model in models.yaml ${role}`;
		const ok = await withRoleApply(() => this.pi.setModel(model));
		if (!ok) return `no auth for ${pick.provider}/${pick.id}`;
		if (pick.thinking) this.pi.setThinkingLevel(pick.thinking);
		return `${role}: ${pick.provider}/${pick.id}${pick.thinking ? `:${pick.thinking}` : ""}`;
	}

	/** `follow role`: clear the session's own pick and take the role's model now. */
	async follow(ctx: ExtensionContext): Promise<string> {
		this.setOverride(false);
		return this.applyRole(ctx);
	}

	/** brook 12-20 "one model rule everywhere": the role's pick now (pickForRole: first signed-in entry not out of quota).
	 * Only for a session following its role: no pin, not a subagent child, and its model is an entry of the role's list.
	 * `earlierOnly`: move only to an entry before the current one (the return after a reset). Returns the new entry, if moved. */
	async repick(ctx: ExtensionContext, earlierOnly: boolean, failed = false): Promise<string | undefined> {
		if (process.env.PI_SUBAGENT_CHILD === "1" || !ctx.model) return undefined;
		if (this.overridden(ctx)) return this.pinnedFallback(ctx, failed);
		const list = roleList(sessionRole(ctx)) ?? [], at = indexIn(list, ctx.model);
		if (at < 0 || (earlierOnly && at === 0)) return undefined;
		const reg = ctx.modelRegistry as { getAvailable?: () => { provider: string; id: string }[]; getAll: () => { provider: string; id: string }[] };
		const pick = pickForRole(sessionRole(ctx), filterModelScope(reg.getAvailable?.() ?? reg.getAll(), modelScope(), ctx.scopedModels));
		if (!pick || (earlierOnly ? indexIn(list, pick) >= at : indexIn(list, pick) === at)) return undefined;
		const r = await this.applyRole(ctx);
		return r.startsWith("no ") ? undefined : r;
	}

	private async pinnedFallback(ctx: ExtensionContext, failed: boolean): Promise<string | undefined> {
		if (!this.preferred) this.preferred = { provider: ctx.model!.provider, id: ctx.model!.id };
		const reg = ctx.modelRegistry as { getAvailable?: () => { provider: string; id: string }[]; getAll: () => { provider: string; id: string }[] };
		const available = filterModelScope(reg.getAvailable?.() ?? reg.getAll(), modelScope(), ctx.scopedModels), preferred = this.preferred;
		const fallback = failed ? fallbackForPinned(sessionRole(ctx), preferred, available) : undefined;
		if (fallback && (!this.fallback || this.fallback.provider !== fallback.provider || this.fallback.id !== fallback.id)) {
			this.fallback = fallback;
			return this.setPinnedModel(ctx, fallback, "no usable account");
		}
		if ((ctx.model!.provider !== preferred.provider || ctx.model!.id !== preferred.id) && !fallbackForPinned(sessionRole(ctx), preferred, available)) {
			this.fallback = undefined;
			return this.setPinnedModel(ctx, preferred, "account usable again");
		}
		return undefined;
	}

	private async setPinnedModel(ctx: ExtensionContext, model: { provider: string; id: string }, reason: string): Promise<string | undefined> {
		const found = ctx.modelRegistry.find(model.provider, model.id);
		if (!found) return undefined;
		await withRoleApply(() => this.pi.setModel(found));
		return `Role fallback: ${model.provider}/${model.id} (${reason})`;
	}

	/** Check the stamp (agent_end and the tick). Applies once per `at`, only when idle, only for this session's role. */
	async check(ctx: ExtensionContext, turnEnded = false): Promise<string | undefined> {
		// brook 12-20: a subagent child (pi-subagents' PI_SUBAGENT_CHILD) runs the model it was launched with; a roles save
		// would move it to table plain and fail its model verification.
		if (process.env.PI_SUBAGENT_CHILD === "1") return undefined;
		const stamp = readApplyStamp(sessionRole(ctx)); // this role's own save time: another role's later save can't hide it
		if (!stamp || stamp.at <= this.seen) return undefined;
		if (!turnEnded && !ctx.isIdle()) return undefined; // busy: the stamp stays unseen until the turn ends
		this.seen = stamp.at;
		if (this.overridden(ctx)) return undefined;
		const r = await this.applyRole(ctx);
		ctx.ui.notify(`models.yaml saved: ${r}`, r.startsWith(stamp.role) ? "info" : "warning");
		return r;
	}
}
