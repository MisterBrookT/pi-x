// @area background/subagents @speed commit
// brook 11-17 (replaces 11-10): "Each worker have their checking time. While in mac side.. All check happened in once?"
// One shared check wakes the parent for every open wait at the earliest time, so a helper row never says "check HH:MM";
// the one earliest time is in the header only. Rows still carry the tracker's nextCheckAt (data), not in their text.
import test from "node:test";
import assert from "node:assert/strict";
import { subagentLine } from "../../plugins/core/subagent-line.ts";
import { clock, createTracker } from "../../plugins/shared/tracker.ts";
import { phoneRows, widgetLines } from "../../plugins/subagents/subagent-widget.ts";
import { publishSubagentChecks } from "../../plugins/core/subagent-line.ts";

const at = (h, m) => new Date(2026, 10, 10, h, m).getTime();

test("the helper line never says 'check HH:MM', due or not", () => {
	const row = { agent: "worker", task: "Phi arch step 3a…", startedAt: 0, model: "opus 5.5", running: true };
	assert.equal(subagentLine({ ...row, nextCheckAt: at(21, 40) }, (48 * 60 + 10) * 1000), "worker  Phi arch step 3a…  48m10s  opus 5.5");
	assert.equal(subagentLine(row, (48 * 60 + 10) * 1000), "worker  Phi arch step 3a…  48m10s  opus 5.5");
	assert.equal(subagentLine({ ...row, running: false, endedAt: 5000, nextCheckAt: at(21, 40) }, 9000), "worker  Phi arch step 3a…  done  5s  opus 5.5", "a finished helper has no check; it reads done (brook 11-12: stays open until closed)");
	assert.equal(clock(at(9, 5)), "09:05");
});

test("Mac lines and phone rows carry the session's one next check (brook 11-18)", () => {
	const tracker = createTracker(() => {});
	tracker.started("subagent", "w1", "worker, scout", at(21, 10));
	tracker.started("chat", "c1", "chat", at(21, 0));
	publishSubagentChecks(tracker.list(), at(21, 40));
	const now = at(21, 12);
	const flow = { asyncId: "w1", status: "running", mode: "workflow", startedAt: at(21, 10), steps: [{ agent: "worker", label: "fix a", status: "running", runId: "c1" }, { agent: "scout", label: "read b", status: "running", runId: "c2" }] };
	const solo = { asyncId: "s1", status: "running", mode: "single", startedAt: at(21, 11), steps: [{ agent: "worker", label: "untracked", status: "running" }] };
	const rows = phoneRows([flow, solo]);
	assert.deepEqual(rows.map(r => r.nextCheckAt), [at(21, 40), at(21, 40), undefined]);
	const theme = { fg: (_c, s) => s, bold: s => s };
	const lines = widgetLines([flow, solo], theme, 120, now).map(l => l.slice(2));
	assert.deepEqual(lines, rows.map(r => subagentLine(r, now)), "Mac text is the phone text");
	for (const l of lines) assert.doesNotMatch(l, /check/);
	publishSubagentChecks(tracker.list(), at(21, 25));
	assert.equal(phoneRows([flow])[0].nextCheckAt, at(21, 25), "the session's one check (brook 11-18)");
});
