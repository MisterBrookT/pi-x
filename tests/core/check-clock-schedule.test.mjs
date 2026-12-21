// @area job/subagents @speed commit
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

test("default: checks at +30 and +60, then leaves the choice to the lead", () => {
	const w = world(); const c = w.make();
	w.run(170 * M);
	assert.deepEqual(w.at(), [30, 60]);
	assert.match(w.sent[0].text, /Next check/);
	assert.match(w.sent[1].text, /The lead decides/);
	assert.equal(c.next(), undefined);
	c.close();
});

test("manual picks move the next wake and can rearm an exhausted schedule", () => {
	const w = world(); const c = w.make();
	w.run(5 * M); assert.ok(c.pick(7));
	w.run(200 * M);
	assert.deepEqual(w.at(), [12, 42]);
	assert.ok(c.pick(7)); w.run(300 * M);
	assert.deepEqual(w.at(), [12, 42, 207]);
	c.close();
});

test("closed over 60 s and reopened: starts again at 30", () => {
	const w = world(); const c = w.make();
	w.run(50 * M); assert.deepEqual(w.at(), [30]);
	w.box.open = 0; c.arm(); w.run(52 * M);
	w.box.open = 1; c.arm(); w.run(120 * M);
	assert.deepEqual(w.at(), [30, 82, 112]);
	c.close();
});

test("/reload (a new clock on the same session schedule) keeps the sequence", () => {
	const w = world(); const a = w.make();
	w.run(50 * M); a.close();
	const b = w.make(); w.run(170 * M);
	assert.deepEqual(w.at(), [30, 60]);
	b.close();
});

test("concrete progress restarts the two checks", () => {
 const w = world(), c = w.make();
 w.run(40 * M); c.progress(); w.run(160 * M);
 assert.deepEqual(w.at(), [30, 70, 100]);
 c.close();
});

test("assignment or progress resets the budget without moving a pending manual wake", () => {
	const w = world(), c = w.make();
	w.run(35 * M);
	assert.ok(c.pick(15));
	w.run(40 * M); c.progress();
	assert.equal(c.next(), 50 * M);
	c.close();
	const restored = w.make();
	w.run(45 * M); restored.progress();
	assert.equal(restored.next(), 50 * M);
	w.run(120 * M);
	assert.deepEqual(w.at(), [30, 50, 80]);
	restored.close();
});
