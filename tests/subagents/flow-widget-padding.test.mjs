// @area background/subagents @speed commit
import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";
// brook 2026-11-22 (/strip): these rules describe the full strip; lean (the default) folds it to one line each.
{ const { createJiti: cj } = await import("jiti"); (await cj(import.meta.url).import("../../plugins/shared/strip-registry.ts")).applyStripPreset("full", false); }

// pi-subagents 0.87: Phi draws the subagent lines (plugins/subagents/subagent-widget.ts, phi arch step 3b).
const { renderWidget } = await import("../../plugins/subagents/subagent-widget.ts");
const theme = { fg: (_c, s) => s, bold: (s) => s };
const job = (n) => ({ asyncId: `job-${n}`, asyncDir: `/tmp/job-${n}`, status: "running", agent: `worker${n}`, mode: "single", stepsTotal: 1, task: "x".repeat(400), startedAt: Date.now(), updatedAt: Date.now(), steps: [{ agent: `worker${n}`, status: "running", task: "x".repeat(400) }] });

for (const count of [1, 2]) {
	test(`collapsed subagent widget has no trailing blank rows with ${count} job(s)`, () => {
		const rows = process.stdout.rows;
		process.stdout.rows = 22; // 3 available widget rows forces the progressive tier
		try {
			const jobs = Array.from({ length: count }, (_, i) => job(i + 1));
			let factory;
			renderWidget({ hasUI: true, ui: { setWidget: (_key, value) => { factory = value; }, getToolsExpanded: () => false } }, jobs);
			const lines = factory(undefined, theme).render(60).map((line) => line.trimEnd());
			assert.doesNotMatch(lines[0], /Async agents/, "no header row (brook 11-09)");
			assert.equal(lines.length, count, JSON.stringify(lines));
			assert.notEqual(lines.at(-1).trim(), "");
		} finally {
			process.stdout.rows = rows;
		}
	});
}

test("single async agent widget is one agent line: name, short task, time; no hint or output path", () => {
	const rows = process.stdout.rows;
	process.stdout.rows = 60;
	try {
		let factory;
		renderWidget({ hasUI: true, ui: { setWidget: (_key, value) => { factory = value; }, getToolsExpanded: () => false } }, [job(1)]);
		const lines = factory(undefined, theme).render(80).map((line) => line.trimEnd());
		assert.equal(lines.length, 1, JSON.stringify(lines));
		// brook 2026-11-22: no "…" (ai slop); the task is cut at a word with nothing added.
		assert.match(lines[0], /^\s*\S worker1  x{39} {2}\d+s$/, "the task in a few words, capped");
		assert.doesNotMatch(lines.join("\n"), /task:|active now|live detail|output:/);
	} finally {
		process.stdout.rows = rows;
	}
});
