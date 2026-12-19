// brook 12-19 (/model roles tab): a save applies in place. The writer (shared/role-models.ts) stamps models-apply.json
// {roles: {role: at}}; each session checks its own role's time at agent_end and on a 5 s tick and applies once per `at`:
// pi.setModel(the first signed-in entry) + pi.setThinkingLevel, now when idle, at turn end when busy. A session's own pick
// (/model, Ctrl+P: a model_select not made by a role apply) wins over its role until `follow role` clears it.
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { sessionEntries } from "../core/session-cache.ts";
import { isRoleApply, pickForRole, readApplyStamp, withRoleApply } from "../shared/role-models.ts";

const OVERRIDE_ENTRY = "phi-model-override";
const AGENT_ENTRY = "phi-agent";

const customs = (ctx: ExtensionContext, type: string) =>
	sessionEntries(ctx).filter(e => e.type === "custom" && (e as { customType?: string }).customType === type) as { data?: Record<string, unknown> }[];

/** The models.yaml key of this session: its phi-agent role (pi = plain), plain pi = `plain`. */
function sessionRole(ctx: ExtensionContext): string {
	const role = customs(ctx, AGENT_ENTRY).at(-1)?.data?.role;
	return typeof role === "string" && role && role !== "pi" ? role : "plain";
}

export class RoleApplier {
	private seen = 0;
	private override: boolean | undefined;
	private readonly pi: ExtensionAPI;
	constructor(pi: ExtensionAPI) { this.pi = pi; }

	/** Start: the current stamp is already in effect for this session (its role was taken from the file). */
	start(ctx: ExtensionContext) {
		this.seen = readApplyStamp(sessionRole(ctx))?.at ?? 0;
		const last = customs(ctx, OVERRIDE_ENTRY).at(-1)?.data?.on;
		this.override = typeof last === "boolean" ? last : false;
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
	onModelSelect(source: string) {
		if (source === "restore" || isRoleApply()) return;
		this.setOverride(true);
	}

	/** Apply the role's list to this session now. Returns the entry applied, or an error. */
	async applyRole(ctx: ExtensionContext): Promise<string> {
		const role = sessionRole(ctx);
		const reg = ctx.modelRegistry as { getAvailable?: () => { provider: string; id: string }[]; getAll: () => { provider: string; id: string }[] };
		const pick = pickForRole(role, reg.getAvailable?.() ?? reg.getAll());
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
