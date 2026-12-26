// @area job/subagents @speed commit
// @passes-on-base the test was wrong, not the clock: it started jobs without progress(), which every plugin calls, started an open id again, and kept an ended job's questions (nightly seed 346624623)
// @passes-on-base invariant check of existing behaviour (950fe1ad, ab24020c, dd4c11b8, cea12723); no behaviour change
// brook 2026-12-09 (refactor phase 5): invariants of the background job lifecycle and session reload, model-based over
// the real tracker (shared/tracker.ts), check clock (shared/check-clock.ts) and named timers (core/single-timer.ts):
//  J1 the tracker lists exactly the started-and-not-ended jobs; an end wakes once with its result; a question wakes
//     once per distinct text;
//  J2 a check fires only while something is open, at 30 then 60 min after the last start, then never on its own
//     until the agent picks; it never fires while the session is held (working);
//  L1 /reload (a fresh clock on the same session id, sources re-added within seconds) keeps the schedule: no check is
//     repeated or skipped because of a reload;
//  L2 any number of reloads leaves one running timer per name (the leak of dd4c11b8).
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { check, fc } from "../helpers/props.mjs";
process.env.PHI_HOME = mkdtempSync(join(tmpdir(), "phi-clock-model-"));
const { createCheckClock } = await import("../../plugins/shared/check-clock.ts");
const { createTracker, WAIT_CHECKS } = await import("../../plugins/shared/tracker.ts");
const { singleInterval, stopSingle } = await import("../../plugins/core/single-timer.ts");

const M = 60_000;
function fakeTimers() {
	const pending = new Map(); let id = 0;
	return { setTimeout(cb, d) { pending.set(++id, { cb, d }); return id; }, clearTimeout(i) { pending.delete(i); }, pending };
}

/** The world: one session, its tracker, a clock that a reload replaces. */
function world(sessionId) {
	let now = 1_000_000;
	const timers = fakeTimers(), sent = [], wakes = [];
	const tracker = createTracker(w => wakes.push(w));
	const make = () => { const c = createCheckClock({ timers, now: () => now, send: (_t, n) => sent.push({ at: now, n }) }); c.source("jobs", { open: () => tracker.size(), cover: t => tracker.cover(t) }); c.session(sessionId); return c; }; // sources, then session: the order plugins/job/index.ts uses
	const w = { timers, sent, wakes, tracker, clock: make(), get now() { return now; } };
	/** Advance the clock, firing due timers in order (only the earliest, like a real event loop). */
	w.advance = ms => {
		const end = now + ms;
		for (;;) {
			const due = [...timers.pending].map(([k, v]) => [k, v, v.at ??= now + v.d]).filter(([, , at]) => at <= end).sort((a, b) => a[2] - b[2])[0];
			if (!due) break;
			now = Math.max(now, due[2]); timers.pending.delete(due[0]); due[1].cb();
		}
		now = end;
	};
	w.reload = () => { w.clock.close(); w.clock = make(); };
	return w;
}

let sessions = 0;
const cmd = fc.oneof(
	fc.record({ k: fc.constant("start"), id: fc.constantFrom("1", "2", "3") }),
	fc.record({ k: fc.constant("end"), id: fc.constantFrom("1", "2", "3") }),
	fc.record({ k: fc.constant("ask"), id: fc.constantFrom("1", "2"), text: fc.constantFrom("q1", "q2") }),
	fc.record({ k: fc.constant("wait"), min: fc.integer({ min: 1, max: 50 }) }),
	fc.record({ k: fc.constant("reload") }),
	fc.record({ k: fc.constant("hold"), on: fc.boolean() }),
);

test("J1 J2 L1: tracker and check schedule under starts, ends, questions, time, holds and reloads", () => {
	check(fc.property(fc.array(cmd, { maxLength: 30 }), steps => {
		const w = world(`s${++sessions}`);
		const open = new Set(), asked = new Map();
		let lastStart, checks = 0, held = false;
		for (const s of steps) {
			const before = w.sent.length;
			if (s.k === "start" && !open.has(s.id)) { // an open id never starts again: job ids only count up
				w.tracker.started("background", s.id, "job", w.now); open.add(s.id); w.clock.progress(); // as the job plugin does
				lastStart = w.now; checks = 0;
			}
			if (s.k === "end") { const had = open.delete(s.id); asked.delete(s.id); const n = w.wakes.length; w.tracker.ended("background", s.id, "done"); assert.equal(w.wakes.length, n + 1); assert.ok(had || !w.tracker.get("background", s.id)); w.clock.arm(); }
			if (s.k === "ask") {
				const n = w.wakes.length, seen = asked.get(s.id) ?? new Set();
				w.tracker.asked("background", s.id, s.text, w.now);
				const once = !open.has(s.id) || !seen.has(s.text);
				assert.equal(w.wakes.length, n + (once ? 1 : 0), "J1 a question wakes once per text");
				if (open.has(s.id)) { seen.add(s.text); asked.set(s.id, seen); }
			}
			if (s.k === "wait") w.advance(s.min * M);
			if (s.k === "reload") { w.reload(); if (held) w.clock.hold(true); }
			if (s.k === "hold") { held = s.on; w.clock.hold(s.on); }
			// J2: what fired in this step
			for (const f of w.sent.slice(before)) {
				assert.ok(f.n > 0, "J2 a check lists something");
				assert.ok(checks < WAIT_CHECKS.length, "at most two automatic checks");
				const due = WAIT_CHECKS.slice(0, checks + 1).reduce((a, b) => a + b, 0);
				assert.ok(f.at >= lastStart + due * M - 1, `J2 check ${checks + 1} not early`);
				checks++;
			}
			if (held && s.k !== "hold") assert.equal(w.sent.length, before, "J2 nothing fires while held");
		}
		assert.deepEqual(w.tracker.list().map(x => x.id).sort(), [...open].sort(), "J1 list = open jobs");
		w.clock.close();
	}), 300);
});

test("L2: one running timer per name after any number of reloads", () => {
	check(fc.property(fc.array(fc.constantFrom("a", "b", "c"), { maxLength: 20 }), names => {
		for (const n of names) singleInterval(`model-${n}`, () => {}, 60_000);
		const live = [...(globalThis.__phiReloadResources ?? new Map()).keys()].filter(k => k.startsWith("model-"));
		assert.deepEqual(live.sort(), [...new Set(names)].map(n => `model-${n}`).sort());
		for (const n of new Set(names)) stopSingle(`model-${n}`);
	}));
});
