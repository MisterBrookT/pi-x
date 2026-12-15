// @area background/subagents @speed commit
// brook, 2026-12-02: under the input a line "5 active agents · standalone: ↓ 343.4k Σ windows · 448.4k spent · workflow usage
// on child rows ↓..." sometimes appears. "He wants it gone: the strip above the input already shows '5 helpers'."
// brook 2026-12-15: pi-subagents is the npm package now (no patch); the wrapper (plugins/subagents/fleet-line.ts) hides it.
// With running subagents the collapsed fleet line renders nothing below the editor; ← still opens the roster.
import assert from "node:assert/strict";
import test from "node:test";
import { fleetThroughWrapper } from "../helpers/fleet-line.mjs";

test("with running subagents the collapsed fleet status renders no line below the editor", t => {
	const h = fleetThroughWrapper(); t.after(h.dispose);
	h.f.entries = [1, 2, 3].map(i => ({ key: `a${i}`, state: "running", tokens: 1000 * i, window: 2000 * i }));
	assert.equal(h.f.active, false);
	assert.deepEqual(h.lines(), []);
});
