// @area job/subagents @speed commit
// brook 12-19 (via desk/tools): "the shared check clock default changes from 30 -> 60 -> stop (the agent picks) to
// 15 -> 30 -> 60 -> 60 -> ..., repeating every 60 min while any wait (job, subagent, session) stays open, until all
// close or the agent overrides with `check minutes=N`."
import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";
const jiti = createJiti(import.meta.url);
const { createCheckClock } = await jiti.import("../../plugins/shared/check-clock.ts");
const M = 60_000;

let ids = 0;
function world() {
	const id = `s${++ids}`;
	let now = 0, t; const sent = [], box = { open: 1 };
	const timers = { setTimeout: (f, d) => (t = { f, at: now + d }), clearTimeout: x => { if (x === t) t = undefined; } };
	const source = { open: () => box.open, cover: () => box.open ? ["job"] : [] };
	const make = () => { const c = createCheckClock({ timers, now: () => now, send: (text) => sent.push({ at: now, text }) }); c.source("jobs", source); c.session(id); return c; };
	/** Run due timers up to `until`; return the fire times. */
	const run = until => { while (t && t.at <= until) { const x = t; t = undefined; now = x.at; x.f(); } now = until; };
	return { make, run, sent, box, at: () => sent.map(s => s.at / M), set now(v) { now = v; }, get now() { return now; } };
}

test("default: checks at +15, +45, +105, +165 min, and each says the next time and how to move it", () => {
	const w = world(); const c = w.make();
	w.run(170 * M);
	assert.deepEqual(w.at(), [15, 45, 105, 165]);
	for (const s of w.sent) { assert.match(s.text, /Next check \d\d:\d\d\.\n`check minutes=N` moves it\.$/); assert.doesNotMatch(s.text, /used up/); }
	c.close();
});

test("a manual pick of N fires at +N, then every 60", () => {
	const w = world(); const c = w.make();
	w.run(5 * M); assert.ok(c.pick(7));
	w.run(200 * M);
	assert.deepEqual(w.at(), [12, 72, 132, 192]);
	c.close();
});

test("closed over 60 s and reopened: starts again at 15", () => {
	const w = world(); const c = w.make();
	w.run(50 * M); assert.deepEqual(w.at(), [15, 45]);
	w.box.open = 0; c.arm(); w.run(52 * M);
	w.box.open = 1; c.arm(); w.run(70 * M);
	assert.deepEqual(w.at(), [15, 45, 67]);
	c.close();
});

test("/reload (a new clock on the same session schedule) keeps the sequence", () => {
	const w = world(); const a = w.make();
	w.run(50 * M); a.close();
	const b = w.make(); w.run(170 * M);
	assert.deepEqual(w.at(), [15, 45, 105, 165]);
	b.close();
});
