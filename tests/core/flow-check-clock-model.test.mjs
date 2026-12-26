// @area job/subagents @speed commit
// @passes-on-base stricter, no behaviour change: the exact time of each check, and `check minutes=N`; it fails with 350be6d (#233) taken out
// @passes-on-base invariant check of existing behaviour (950fe1ad, ab24020c, dd4c11b8, cea12723); no behaviour change
// brook 2026-12-09 (refactor phase 5): invariants of the background job lifecycle and session reload, model-based over
// the real tracker (shared/tracker.ts), check clock (shared/check-clock.ts) and named timers (core/single-timer.ts):
//  J1 the tracker lists exactly the started-and-not-ended jobs; an end wakes once with its result; a question wakes
//     once per distinct text;
//  J2 a check fires only while something is open, at 30 then 60 min after the last start, then never on its own
//     until the agent picks; a picked time stays when work starts; it never fires while the session is held (working);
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
	fc.record({ k: fc.constant("pick"), min: fc.integer({ min: 1, max: 50 }) }),
);

/** Orders that once went red, or that show a fixed bug: run every time, whatever the seed. */
const start = id => ({ k: "start", id }), end = id => ({ k: "end", id }), ask = (id, text) => ({ k: "ask", id, text }), wait = min => ({ k: "wait", min }), pick = min => ({ k: "pick", min });
const FOUND = [
	[start("1"), wait(1), end("1"), start("1"), wait(29), wait(1)], // nightly seed 346624623
	[start("2"), start("1"), ask("2", "q2"), end("2"), start("2"), ask("2", "q2"), ask("2", "q2")],
	[start("1"), wait(50), wait(50), wait(50)], // #232: two automatic checks, no third
	[start("1"), pick(5), start("2"), wait(10)], // #233: new work keeps the picked time
];

test("J1 J2 L1: tracker and check schedule under starts, ends, questions, time, holds and reloads", () => {
	const run = steps => {
		const w = world(`s${++sessions}`);
		const open = new Set(), asked = new Map();
		let held = false;
		// The rule: `due` = the next check, `n` = checks since the last start, `picked` = the agent chose `due`.
		let due, count = 0, picked = false, emptyAt;
		const want = [], fired = at => { want.push(at); picked = false; count++; due = count < WAIT_CHECKS.length ? due + WAIT_CHECKS[count] * M : undefined; };
		for (const s of steps) {
			const before = w.sent.length;
			if (s.k === "start" && !open.has(s.id)) { // an open id never starts again: job ids only count up
				w.tracker.started("background", s.id, "job", w.now); open.add(s.id); w.clock.arm(); w.clock.progress(); // as the job plugin does
				if (emptyAt !== undefined && w.now - emptyAt >= M) picked = false; // the pick was for work that has ended
				emptyAt = undefined; count = 0; if (!picked) due = w.now + WAIT_CHECKS[0] * M;
			}
			if (s.k === "end") { const had = open.delete(s.id); asked.delete(s.id); const n = w.wakes.length; w.tracker.ended("background", s.id, "done"); assert.equal(w.wakes.length, n + 1); assert.ok(had || !w.tracker.get("background", s.id)); w.clock.arm(); if (had && !open.size) emptyAt = w.now; }
			if (s.k === "ask") {
				const n = w.wakes.length, seen = asked.get(s.id) ?? new Set();
				w.tracker.asked("background", s.id, s.text, w.now);
				const once = !open.has(s.id) || !seen.has(s.text);
				assert.equal(w.wakes.length, n + (once ? 1 : 0), "J1 a question wakes once per text");
				if (open.has(s.id)) { seen.add(s.text); asked.set(s.id, seen); }
			}
			if (s.k === "wait") {
				const end = w.now + s.min * M;
				if (open.size && !held) for (let t = w.now; due !== undefined && due <= end;) fired(t = Math.max(t, due));
				w.advance(s.min * M);
			}
			if (s.k === "pick") { assert.equal(w.clock.pick(s.min), open.size > 0); if (open.size) { due = w.now + s.min * M; picked = true; } }
			if (s.k === "reload") { w.reload(); if (held) w.clock.hold(true); if (!open.size) { due = undefined; count = 0; picked = false; } }
			if (s.k === "hold") { held = s.on; w.clock.hold(s.on); if (!held && open.size && due <= w.now) fired(w.now); }
			assert.deepEqual(w.sent.map(f => f.at / M), want.map(t => t / M), "J2 L1 each check at its time, none missing");
			assert.ok(w.sent.slice(before).every(f => f.n > 0), "J2 a check lists something");
			if (held && s.k !== "hold") assert.equal(w.sent.length, before, "J2 nothing fires while held");
		}
		assert.deepEqual(w.tracker.list().map(x => x.id).sort(), [...open].sort(), "J1 list = open jobs");
		w.clock.close();
	};
	for (const steps of FOUND) run(steps);
	check(fc.property(fc.array(cmd, { maxLength: 30 }), run), 300);
});

test("L2: one running timer per name after any number of reloads", () => {
	check(fc.property(fc.array(fc.constantFrom("a", "b", "c"), { maxLength: 20 }), names => {
		for (const n of names) singleInterval(`model-${n}`, () => {}, 60_000);
		const live = [...(globalThis.__phiReloadResources ?? new Map()).keys()].filter(k => k.startsWith("model-"));
		assert.deepEqual(live.sort(), [...new Set(names)].map(n => `model-${n}`).sort());
		for (const n of new Set(names)) stopSingle(`model-${n}`);
	}));
});
