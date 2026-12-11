// @area background/subagents @speed commit
// brook 11-09: no blank padding rows; collapsed, every job is one line with no header row. Since pi-subagents 0.87 Phi
// draws these lines itself (plugins/subagents/subagent-widget.ts, phi arch step 3b); upstream's widget is off.
import test from "node:test";
import assert from "node:assert/strict";
import { widgetLines } from "../../plugins/subagents/subagent-widget.ts";

const theme = { fg: (_c, s) => s, bold: s => s };
const job = n => ({ asyncId: `j${n}`, status: "running", mode: "single", startedAt: 0, steps: [{ agent: "worker", status: "running", sessionName: `worker: task ${n}`, model: "phi-anthropic/claude-opus-5-5" }] });

test("async agents widget: no blank padding rows under the job lines", () => {
	const lines = widgetLines([job(1)], theme, 80, 1000);
	assert.equal(lines.length, 1);
	assert.ok(lines.every(l => l.trim()));
});

test("async agents widget: collapsed, every job is one line with no header row (brook 11-09)", () => {
	const lines = widgetLines([job(1), job(2), job(3)], theme, 80, 1000);
	assert.equal(lines.length, 3);
	assert.doesNotMatch(lines.join("\n"), /Async agents/);
	const many = widgetLines(Array.from({ length: 9 }, (_, i) => job(i)), theme, 80, 1000, 6);
	assert.equal(many.length, 6); assert.equal(many.at(-1), "+4 more");
});
