/**
 * One tracker for background jobs and subagents (brook 11-10: "they can split from the role ... just in
 * code part, they can organized together, share some mechanism and code"; checks: "just as we said 30->60->decide"; brook 12-19: now 15, 30, then every 60).
 *
 * Each role reports three events: started, ended (done/failed), asked (a question or real news).
 * The agent wakes only for:
 *   1. ended: one line with the result;
 *   2. asked: the question itself, once (the same text again is dropped);
 *   3. quiet checks: one schedule for all open waits, kept by shared/check-clock.ts (brook 11-18).
 * Nothing else wakes it. `list()`/`line()` are the one list of what is running (prompt line, footer, phone).
 */
export type Role = "background" | "subagent";
/** Quiet checks (brook 12-19): 15, 30, then 60 min; the last value repeats while anything stays open. */
export const WAIT_CHECKS = [15, 30, 60] as const;
const M = 60_000;
export const clock = (t: number) => { const d = new Date(t); return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };

export type Item = { role: Role; id: string; label: string; at: number; asked?: string[] };
export type Wake = { role: Role; id: string; kind: "ended" | "asked"; text: string };

const NAME: Record<Role, string> = { background: "Job", subagent: "Subagent" };

export function createTracker(wake: (w: Wake) => void, onChange: () => void = () => {}) {
	const items = new Map<string, Item>();
	const key = (role: Role, id: string) => `${role}:${id}`;
	const touch = (x: Item, now: number) => { x.at = now; };
	return {
		started(role: Role, id: string, label: string, now = Date.now()) {
			items.set(key(role, id), { role, id, label, at: now });
			onChange();
		},
		/** `text` undefined: the role already delivered its own result message (upstream subagents); only the list changes. */
		ended(role: Role, id: string, text?: string) {
			const had = items.delete(key(role, id));
			if (text) wake({ role, id, kind: "ended", text: text.split("\n")[0]!.slice(0, 240) });
			if (had) onChange();
		},
		/** A question or real news: wakes once per distinct text ("no news for" counts from here). `deliver: false` when the role already woke the agent itself. */
		asked(role: Role, id: string, text: string, now = Date.now(), deliver = true) {
			const x = items.get(key(role, id));
			if (x) { if (x.asked?.includes(text)) return; (x.asked ??= []).push(text); touch(x, now); onChange(); }
			if (deliver) wake({ role, id, kind: "asked", text });
		},
		/** For the shared check clock (shared/check-clock.ts): one line per open item. `skip` leaves an item out (a paused goal's job). */
		cover(now = Date.now(), o: { skip?: (x: Item) => boolean; extra?: (x: Item) => string } = {}) {
			const lines: string[] = [];
			for (const x of items.values()) {
				if (o.skip?.(x)) continue;
				lines.push(`${NAME[x.role]} ${x.id} (${x.label}): no news for ${Math.round((now - x.at) / M)} min, still running.${o.extra?.(x) ?? ""}`);
			}
			return lines;
		},
		get: (role: Role, id: string) => items.get(key(role, id)),
		list: () => [...items.values()],
		size: () => items.size,
		clear() { items.clear(); onChange(); },
		/** Carry items across /reload. */
		load(list: Item[]) { for (const { role, id, label, at, asked } of list) items.set(key(role, id), { role, id, label, at, ...(asked ? { asked } : {}) }); onChange(); },
	};
}
export type Tracker = ReturnType<typeof createTracker>;

/** The one prompt line: "[ACTIVE BACKGROUND WORK] job 1 (rerun), subagent r1 (worker); next check 14:30". @public */
export function trackerLine(list: Item[], next?: number): string | undefined {
	if (!list.length) return undefined;
	const word: Record<Role, string> = { background: "job", subagent: "subagent" };
	return `[ACTIVE BACKGROUND WORK] ${list.map(x => `${word[x.role]} ${x.id} (${x.label})`).join(", ")}${next ? `; next check ${clock(next)}` : ""}. Ends and questions wake you; no polling.`;
}
