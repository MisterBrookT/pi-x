/**
 * One check clock per session (brook 11-11, via 4u: "one shared check" for all waits; "simpler and more elegant").
 *
 * brook 11-18: "treat all background jobs, other sessions, and subagents both as jobs, and jobs should checked
 * together with like 30m, 60m, auto". Each kind of wait (subagents, background jobs) is a source that only
 * says how many are open and lists them. One timer checks at +30 and +60 minutes, then leaves the next move to the lead.
 * Assignment or concrete progress restarts the cadence. An explicit check moves the next wake only.
 * Events (a reply, an end, an error, a question) do not go through here: each role still wakes at once.
 */
import { guard } from "./host-services.ts";
import { injection } from "./injection.ts";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { talkVia } from "./talk-send.ts";
import { clock as hhmm, WAIT_CHECKS } from "./tracker.ts";
import { Type } from "typebox";

export type Source = { open(): number; cover(now: number): string[] };
/** The session's schedule: checks fired so far, and the next one (undefined: nothing open). */
export type Schedule = { n: number; next?: number; manual?: boolean; emptySince?: number };
/** A /reload drops and re-adds every source within seconds; only a longer empty spell resets the schedule. */
const RESET_AFTER_MS = 60_000;
const M = 60_000;
/** Minutes after check number n (0-based); the last value repeats. */
const gap = WAIT_CHECKS[0] * M;
const MOVE = "`check minutes=N` moves it.";
type Timers = Pick<typeof globalThis, "setTimeout" | "clearTimeout">;
type StatusUi = { setStatus(key: string, text?: string): void };
/** The status key the clock owns; the status row shows this one time ("check 21:44") instead of each plugin's own. */
export const CHECK_STATUS = "phi-check-time";
/** @public (tests) */
export const checkStatus = (next?: number) => next === undefined ? undefined : `check ${hhmm(next)}`;

/** brook 11-18: "remind main agent to check them by themselves ... to see if they are on right direction". */
// brook 11-18: "check whether it's on the right path, including efficiency ... very general" (news-infra missed a
// worker re-running the full suite 34 times: it judged the diff, not how the work was done).
const CHECK_YOURSELF = `Check each one as its lead would. Open its log or session, not only its result, and judge:
- Direction: is it doing what was asked, and is that still needed?
- Approach: is the way it works sensible and efficient? Watch for slow steps repeated, broad runs where a focused one would do, waiting instead of working, going in circles.
- Progress: is it closer to done than at the last check?
If something is off, steer it with the specific fix, or stop it. If not, leave it alone.`;

export function createCheckClock(o: { send: (text: string, n: number) => void; timers?: Timers; now?: () => number; changed?: (next?: number) => void; schedule?: Schedule }) {
	const timers = o.timers ?? globalThis, now = o.now ?? Date.now;
	const sources = new Map<string, Source>();
	let s: Schedule = o.schedule ?? { n: 0 };
	let timer: ReturnType<typeof setTimeout> | undefined, held = false, closed = false, last: number | undefined = -1;
	// brook 12-19: the clock is the one writer of CHECK_STATUS (jobs and sessions both open waits; neither paints the time).
	let ui: StatusUi | undefined;
	const paint = (n?: number) => guard(() => ui?.setStatus(CHECK_STATUS, checkStatus(n)));
	const open = () => { let n = 0; for (const x of sources.values()) n += x.open(); return n; };
	/** Nothing open: the schedule resets. The first open wait starts it (30 min). */
	const next = () => {
		const t = now();
		if (!open()) { s.emptySince ??= t; return undefined; }
		if (s.emptySince !== undefined && t - s.emptySince >= RESET_AFTER_MS) { s.n = 0; s.next = undefined; s.manual = false; }
		s.emptySince = undefined;
		if (s.n === 0 && s.next === undefined) s.next = t + gap;
		return s.next;
	};
	const arm = () => {
		timers.clearTimeout(timer); timer = undefined;
		const n = closed ? undefined : next();
		if (n !== last) { last = n; paint(n); o.changed?.(n); }
		if (n === undefined || held) return;
		timer = timers.setTimeout(() => guard(() => { timer = undefined; fire(); }), Math.max(0, n - now()));
		(timer as { unref?: () => void } | undefined)?.unref?.();  // a pending check never keeps the process alive
	};
	const fire = () => {
		if (closed) return;
		const t = now(), due = next();
		if (due === undefined || due > t) return arm();
		const lines = [...sources.values()].flatMap(x => x.cover(t));
		s.manual = false;
		s.n++; s.next = s.n < WAIT_CHECKS.length ? due + gap : undefined;
		const after = s.next;
		if (lines.length) o.send(`Check (${lines.length} open wait${lines.length === 1 ? "" : "s"}):\n${lines.map(l => `- ${l}`).join("\n")}\n${CHECK_YOURSELF}\n${after === undefined ? "No more automatic checks. The lead decides whether to follow up; nothing is stopped or blocked." : `Next check ${hhmm(after)}.`}\n${MOVE}`, lines.length);
		arm();
	};
	return {
		/** Add or replace a source (a /reload re-registers it), then re-arm. */
		source(name: string, s: Source) { sources.set(name, s); arm(); },
		drop(name: string) { sources.delete(name); arm(); },
		/** Call after any wait changes: the timer moves to the new earliest check. */
		arm,
		next: () => closed ? undefined : next(),
		/** Where the next check time shows (a session's ctx.ui; each plugin passes it at session_start, the latest wins). */
		show(u: StatusUi) { ui = u; paint(closed ? undefined : next()); },
		/** Use this session's schedule (kept across /reload by session id; a new session starts fresh). */
		session(id: string) { const all = ((globalThis as unknown as Record<symbol, Map<string, Schedule> | undefined>)[SCHEDULES] ??= new Map()); let x = all.get(id); if (!x || !open()) all.set(id, x = { n: 0 }); if (x !== s) { s = x; arm(); } },  // nothing open at start: a fresh schedule
		/** The agent picked the next check, for all open waits; it can also rearm a spent schedule for one wake. False when nothing is open. */
		progress() { s.n = 0; if (!s.manual) s.next = now() + gap; s.emptySince = undefined; arm(); },
		pick(minutes: number) { if (!open()) return false; s.manual = true; s.next = now() + minutes * M; arm(); return true; },
		/** While the session works, due checks wait (a reply during the turn may close them); release fires what is due. */
		hold(on: boolean) { held = on; if (on) { timers.clearTimeout(timer); timer = undefined; } else fire(); },
		close() { closed = true; timers.clearTimeout(timer); timer = undefined; sources.clear(); last = -1; },
		open() { closed = false; arm(); },
	};
}
/** Schedules by session id: a /reload makes a new clock instance, and the schedule carries over. */
const SCHEDULES = Symbol.for("phi.check-schedules");
export type CheckClock = ReturnType<typeof createCheckClock>;

/** Asked on the bus as { clock }: the plugin that made the session's clock answers. */
const CLOCK_QUERY = "phi:check-clock:query";

/** The session's one clock. The bus is what the plugins of a session share: Pi gives each plugin its own `pi.events` object,
 *  so keying by that object gave jobs and sessions a clock each. A /reload drops the listener, and the new plugins make a new clock. */
export function sharedClock(pi: ExtensionAPI, o: { timers?: Timers; now?: () => number } = {}): CheckClock {
	const q: { clock?: CheckClock } = {};
	pi.events?.emit?.(CLOCK_QUERY, q);
	if (q.clock) return q.clock;
	const inject = injection(pi, "phi-check", talkVia(pi));
	const clock = createCheckClock({ ...o, send: (text, n) => inject({ kind: "check", summary: `${n} open wait${n === 1 ? "" : "s"}`, text }, { triggerTurn: true, deliverAs: "followUp" }),
		changed: () => guard(() => pi.events?.emit?.(CHECK_CHANGED, {}), pi) });
	pi.events?.on?.(CLOCK_QUERY, (x: unknown) => { (x as { clock?: CheckClock }).clock ??= clock; });
	return clock;
}
/** Emitted when the shared next check moves (status rows repaint). */
export const CHECK_CHANGED = "phi:check-changed";

/** brook 12-17: the one way to say "next check in N min", for every source (jobs, subagents, sessions). Registered once, by the job plugin. */
export function registerCheckTool(pi: ExtensionAPI, checks: CheckClock, now: () => number = Date.now): void {
	pi.registerTool({
		name: "check",
		label: "Check",
		description: "Set the next check for everything open (jobs, subagents, sessions) in N minutes; an explicit check moves the next wake. Automatic checks are 30 and 60 minutes after work opens or progress is reported.",
		parameters: Type.Object({ minutes: Type.Number({ minimum: 1, description: "Minutes until the next check." }) }),
		async execute(_id, params) {
			if (!checks.pick(params.minutes)) throw new Error("Nothing open to check on.");
			return { content: [{ type: "text" as const, text: `Next check at ${hhmm(now() + params.minutes * M)}, for everything open.` }], details: {} };
		},
	});
}
