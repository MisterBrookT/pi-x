// The desk: one session above every meta session, for overall status talks (docs/agents.md "The desk").
// phi.db kv `desk` {session, was}: `session` is the desk now ("" = none), `was` the one before, so the metas it led move.
// Exactly one desk: `/session desk` claims it; the session that held it notices (its next prompt, or the tick) and goes
// back to plain pi. The board's parent links (base plugins/remote/hub/groups.ts, POST /api/groups/parent) put the meta
// sessions under the desk: when a session becomes the desk, every live meta with no parent or the old desk as parent;
// when a session becomes meta, itself if it has no parent. A parent brook set by drag elsewhere is kept.
import { kvGet, kvSet } from "../core/phidb.ts";
import type { Hub } from "./run.ts";

export const DESK = "desk", META = "meta";
const KEY = "desk";
/** How often a desk checks it still is one (ms). */
export const DESK_TICK_MS = 15_000;

interface DeskState { session?: string; was?: string; at?: number }
const read = (): DeskState => { try { return kvGet<DeskState>(KEY, {}) ?? {}; } catch { return {}; } };
/** The desk session's id, or undefined. */
export const deskNow = (): string | undefined => read().session || undefined;
/** Make `id` the desk; returns the session that led the metas before (the old desk), if any. */
export function claimDesk(id: string): string | undefined {
	const s = read(), old = s.session || s.was;
	kvSet(KEY, { session: id, was: old && old !== id ? old : undefined, at: Date.now() });
	return old && old !== id ? old : undefined;
}
/** `id` stops being the desk (it took another role); the metas keep their link until a new desk takes them. */
export function leaveDesk(id: string): void {
	if (read().session === id) kvSet(KEY, { session: "", was: id });
}

/** When the desk was last claimed (ms), or undefined. */
export const deskClaimedAt = (): number | undefined => read().at;
/** brook 12-21: a claimant gets this long to show up live on the hub before the old desk takes the desk back. */
export const CLAIM_GRACE_MS = 60_000;

interface BoardSession { id: string; role?: string; parent?: string }
const sessions = async (hub: Hub): Promise<BoardSession[]> => {
	const r = await hub("/api/groups");
	if (r.status !== 200) throw new Error(`hub /api/groups answered ${r.status}`);
	return (r.body as unknown as { sessions?: BoardSession[] }).sessions ?? [];
};
const setParent = async (hub: Hub, session: string, parent: string) => {
	const r = await hub("/api/groups/parent", { session, parent });
	if (r.status !== 200) throw new Error(`hub /api/groups/parent answered ${r.status}${r.body?.error ? `: ${r.body.error}` : ""}`);
};

/** Is `id` a live Pi session? The board's own source: the hub's live sessions (/api/groups). Throws when the hub is down. */
export const isLive = async (hub: Hub, id: string): Promise<boolean> => (await sessions(hub)).some(s => s.id === id);

/**
 * The desk has no parent (one started from another session's bash names that session), then every live meta with no
 * parent, or the old desk as parent, goes under it. The desk's own parent goes first: a desk under a meta made linking
 * that meta a loop, which the hub refuses. One failed link does not stop the rest; all failures are thrown together.
 * The desk runs it again on its tick, so a desk not yet on the hub, or a meta that came later, is placed within a tick.
 * Returns how many metas moved.
 */
export async function linkMetas(hub: Hub, desk: string, old?: string): Promise<number> {
	const all = await sessions(hub), me = all.find(s => s.id === desk);
	if (!me || me.parent) await setParent(hub, desk, "");
	const metas = all.filter(s => s.role === META && s.id !== desk && (!s.parent || s.parent === old));
	const failed: string[] = [];
	for (const m of metas) await setParent(hub, m.id, desk).catch((e: Error) => failed.push(`${m.id}: ${e.message}`));
	if (failed.length) throw new Error(`metas not linked: ${failed.join("; ")}`);
	return metas.length;
}
/** A session that just became meta goes under the desk, unless it has a parent already. */
export async function linkUnderDesk(hub: Hub, me: string): Promise<boolean> {
	const desk = deskNow();
	if (!desk || desk === me) return false;
	const mine = (await sessions(hub)).find(s => s.id === me);
	if (mine?.parent) return false;
	await setParent(hub, me, desk);
	return true;
}
