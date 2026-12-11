// @area background/subagents @speed commit
// brook, 2026-11-11: "we do have spinner showing the subagent... no need to add them, instead, we'd better checking such
// consistency, that's the key." / "if you launch a subagent right now, they do have correct render. but sometimes like
// this, it's gone, while the launched subagent becomes a ghost that i cannot see. instead of just adding another spinner."
// The existing line recovers live runs from the run dirs (live pid, owner session), and the doctor compares UI vs truth.
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";
const jiti = createJiti(import.meta.url);
const W = await jiti.import("../../plugins/subagents/subagent-widget.ts");
const { subagentConsistency } = await import("../../scripts/doctor.mjs");

const DEAD = 2 ** 22 + 12345; // no such pid
function runs(list) {
	const dir = mkdtempSync(join(tmpdir(), "ghost-")); mkdirSync(join(dir, ".active-runs"));
	for (const [id, s] of Object.entries(list)) { mkdirSync(join(dir, id)); writeFileSync(join(dir, id, "status.json"), JSON.stringify({ runId: id, sessionId: "S", mode: "single", startedAt: 1, steps: [{ agent: "worker", label: id, status: "running" }], ...s })); writeFileSync(join(dir, ".active-runs", id), ""); }
	return dir;
}

test("a run dir with a live pid owned by the session shows, with no start event seen (after reload)", () => {
	const jobs = W.sessionJobs("S", runs({ live: { state: "running", pid: process.pid } }));
	assert.deepEqual(jobs.map(j => j.asyncId), ["live"]);
});

test("a dead pid or a finished status does not show; another session's run does not show", () => {
	const jobs = W.sessionJobs("S", runs({ dead: { state: "running", pid: DEAD }, done: { state: "complete", pid: process.pid }, other: { state: "running", pid: process.pid, sessionId: "T" } }));
	assert.deepEqual(jobs, []);
});

test("upstream clearing the shared 'subagent-async' key (its own widget is off) does not leave a ghost: the next tick redraws", () => {
	// pi-subagents rerenderWidget: emits subagent:jobs-changed, then renderWidget(ctx, []) -> setWidget("subagent-async", undefined).
	// Pi disposes the removed component; Phi's draw-once cache must notice and register the line again.
	const mounted = new Map();
	const ctx = { hasUI: true, mode: "tui", ui: { setWidget: (k, c) => { mounted.get(k)?.dispose?.(); if (c === undefined) mounted.delete(k); else mounted.set(k, c({ requestRender() {} }, { fg: (_c, t) => t, bold: t => t })); } } };
	const jobs = W.sessionJobs("S", runs({ a: { state: "running", pid: process.pid } }));
	W.renderWidget(ctx, jobs);
	assert.ok(mounted.has(W.WIDGET_KEY));
	ctx.ui.setWidget(W.WIDGET_KEY, undefined); // upstream, after every steer/refresh/compaction/tool_result
	W.renderWidget(ctx, jobs); // Phi's 1 s tick
	assert.ok(mounted.has(W.WIDGET_KEY), "the line is back");
	assert.equal(W.uiShowsLine(ctx), true);
});

test("doctor: mismatch when the UI and the truth differ, OK when they match", () => {
	assert.equal(subagentConsistency("4u", ["a", "b"], { rows: 2, shown: true }).ok, true);
	const ghost = subagentConsistency("4u", ["a", "b"], { rows: 2, shown: false });
	assert.equal(ghost.ok, false); assert.match(ghost.msg, /4u.*2 live.*not drawn/);
	const missing = subagentConsistency("4u", ["a", "b"], { rows: 1, shown: true });
	assert.equal(missing.ok, false); assert.match(missing.msg, /4u.*2 live.*1 shown/);
	const dead = subagentConsistency("4u", [], { rows: 1, shown: true });
	assert.equal(dead.ok, false); assert.match(dead.msg, /0 live.*1 shown/);
	assert.equal(subagentConsistency("4u", [], { rows: 0 }).ok, true);
});

test("pi-subagents cannot clear Phi's own 'subagent-async' line through its ctx (its widget is off; Phi owns the key)", async () => {
	const { withAnimatedSubagentWidgets } = await jiti.import("../../plugins/shared/subagent-spinner.ts");
	const calls = [];
	const ctx = { mode: "tui", hasUI: true, ui: { setWidget: (k, c) => calls.push([k, c]) } };
	withAnimatedSubagentWidgets(ctx).ui.setWidget("subagent-async", undefined);
	assert.deepEqual(calls, []);
	withAnimatedSubagentWidgets(ctx).ui.setWidget("subagent-fleet-status", undefined);
	assert.equal(calls.length, 1, "other keys pass");
});
