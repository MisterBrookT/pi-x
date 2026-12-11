// @area background/subagents @speed commit
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";
const jiti = createJiti(import.meta.url);
const W = await jiti.import("../../plugins/subagents/subagent-widget.ts");

function runs() {
	const dir = mkdtempSync(join(tmpdir(), "sa-")); mkdirSync(join(dir, ".active-runs"));
	const put = (id, s) => { mkdirSync(join(dir, id)); writeFileSync(join(dir, id, "status.json"), JSON.stringify({ runId: id, sessionId: "S", startedAt: 1, ...s })); writeFileSync(join(dir, ".active-runs", id), ""); };
	put("wf2", { mode: "workflow", state: "running", steps: [{ agent: "worker", sessionName: "worker", label: "task-1", runId: "c1", status: "running" }] });
	put("c1", { mode: "single", state: "running", steps: [{ agent: "worker", sessionName: "worker: Repo ~/x: split plugins remote into folders", description: "[prompt redacted]", status: "running" }] });
	return dir;
}

test("a resumed workflow child shows its task, not 'worker worker' (brook 11-10 screenshot)", () => {
	const rows = W.phoneRows(W.sessionJobs("S", runs()));
	assert.equal(rows.length, 1);
	assert.notEqual(rows[0].task, "worker");
	assert.match(rows[0].task, /Repo|split/);
});

test("the line is registered once while helpers run; later ticks update it in place (no 1 s flicker)", () => {
	let sets = 0;
	const ctx = { hasUI: true, mode: "tui", ui: { setWidget: () => { sets++; } } };
	const jobs = W.sessionJobs("S", runs());
	W.renderWidget(ctx, jobs); W.renderWidget(ctx, jobs); W.renderWidget(ctx, jobs);
	assert.equal(sets, 1);
	W.renderWidget(ctx, []); assert.equal(sets, 2);
});

test("after /reload (same ctx, widgets cleared) the line is drawn again (brook 11-10: lines vanished)", () => {
	let sets = 0;
	const ctx = { hasUI: true, mode: "tui", ui: { setWidget: () => { sets++; } } };
	const jobs = W.sessionJobs("S", runs());
	W.renderWidget(ctx, jobs); W.forgetWidget(ctx); W.renderWidget(ctx, jobs);
	assert.equal(sets, 2);
});
