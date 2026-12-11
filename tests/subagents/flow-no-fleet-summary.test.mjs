// @area background/subagents @speed commit
// brook, 2026-12-02: under the input a line "5 active agents · standalone: ↓ 343.4k Σ windows · 448.4k spent · workflow usage
// on child rows ↓..." sometimes appears. "He wants it gone: the strip above the input already shows '5 helpers'."
// With running subagents the collapsed fleet line renders nothing below the editor; ← still opens the roster.
import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";
const { SubagentFleetStatus } = await createJiti(import.meta.url).import("../../plugins/subagents/backend/src/tui/fleet-status.js");

test("with running subagents the collapsed fleet status renders no line below the editor", () => {
	const f = new SubagentFleetStatus({ asyncJobs: new Map(), foregroundRuns: new Map() }, () => {});
	const entries = [1, 2, 3, 4, 5].map(i => ({ key: `a${i}`, state: "running", tokens: 1000 * i, window: 2000 * i }));
	Object.assign(f, { entries, hasInlineSurface: () => true, active: false });
	assert.deepEqual(f.render(120, { fg: (_c, s) => s, bold: s => s }), []);
});
