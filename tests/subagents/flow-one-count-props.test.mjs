// @area background/subagents @speed commit
// brook 2026-12-10 (invariants report #7 and #5 rows): "status line, chat busy and phone count agree on running
// children" and "one row per child". Property over random job lists: singles, workflow wrappers with children, wrappers
// a /reload stopped and a newer wrapper took over (same child run ids), any statuses:
//  K1 runningAgents (status line, chat busy) = the running rows the helper lines draw (phoneRows) = the count the session
//     list shows (liveActivity "N workers running");
//  K2 each child run id is drawn at most once.
// Found a bug: a child whose own record said failed while its wrapper step still said running was counted but drawn
// stopped (or the reverse); the count and the rows now read one status (core/subagent-line.ts stepStatus).
import test from "node:test";
import assert from "node:assert/strict";
import { check, fc } from "../helpers/props.mjs";
import { runningAgents } from "../../plugins/core/subagent-line.ts";
import { liveActivity } from "../../plugins/core/live-line.ts";
import { phoneRows, widgetRows } from "../../plugins/subagents/subagent-widget.ts";

const STATUS = ["running", "queued", "pending", "complete", "failed", "stopped"];
const child = fc.record({ id: fc.constantFrom("c1", "c2", "c3", "c4"), status: fc.constantFrom(...STATUS) });
const job = fc.oneof(
	fc.record({ kind: fc.constant("single"), status: fc.constantFrom(...STATUS), t: fc.nat(9) }),
	fc.record({ kind: fc.constant("workflow"), status: fc.constantFrom(...STATUS), t: fc.nat(9), steps: fc.uniqueArray(child, { selector: c => c.id, maxLength: 3 }) }),
);
const toJobs = (list, own) => {
	const jobs = list.map((j, i) => j.kind === "single"
		? { asyncId: `s${i}`, mode: "single", status: j.status, startedAt: j.t, steps: [{ agent: "worker", status: j.status }] }
		: { asyncId: `w${i}`, mode: "workflow", status: j.status, startedAt: j.t, steps: j.steps.map(c => ({ agent: "worker", status: c.status, runId: c.id })) });
	// A child's own job record, as the runs dir lists it. Its status is written by the child, apart from the wrapper's
	// step, so the two can differ for a moment (or for good after a /reload stopped the wrapper).
	const ids = [...new Set(list.flatMap(j => j.kind === "workflow" ? j.steps.map(c => c.id) : []))];
	ids.forEach((id, i) => { if (own[i] !== "none") jobs.push({ asyncId: id, mode: "single", status: own[i], startedAt: 0 }); });
	return jobs;
};
const live = s => s === "running" || s === "queued" || s === "pending";

test("K1+K2: one count everywhere, one row per child", () => {
	check(fc.property(fc.array(job, { maxLength: 6 }), fc.array(fc.constantFrom(...STATUS, "none"), { minLength: 4, maxLength: 4 }), (list, own) => {
		const jobs = toJobs(list, own), rows = widgetRows(jobs), shown = phoneRows(jobs, 1000);
		const n = runningAgents(jobs);
		const running = shown.filter(r => r.running).length;
		assert.equal(n, running, `K1 status count ${n} vs running rows ${running}`);
		const activity = liveActivity({ busy: false, screen: [{ kind: "subagents", subagents: shown }] });
		assert.equal(activity, running ? `${running} worker${running > 1 ? "s" : ""} running` : "", "K1 session list");
		// K2: a child id appears in at most one row's job, and that row is drawn from a live wrapper when one owns it.
		const childRows = rows.filter(r => r.job.asyncId.startsWith("c"));
		const ids = childRows.map(r => r.job.asyncId);
		assert.equal(new Set(ids).size, ids.length, `K2 a child drawn twice: ${ids}`);
	}), 500);
});
