// @area job/subagents @speed commit
// brook, 2026-11-17 (replaces 11-13 "leaves when received"): "finished subagent rows should close automatically":
// every finished row (OK, failed, stopped, paused) leaves the rows knobs.json subagents.closeAfterSeconds (default 60)
// after it finished; the result stays in the chat. Running rows stay. By finish time, so a workflow resumed under a new
// run id (seen 11-17: its rows stayed "done 20m ago" forever) and its children leave too. subagent action=close still
// drops one at once; steer still resumes a run that left. Done rows are not running: they are not in the live list
// (footer, tracker, check clock, doctor), only in the open list.
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";
const jiti = createJiti(import.meta.url);
// A short knob for the tests: 5 s.
process.env.PHI_HOME = mkdtempSync(join(tmpdir(), "phihome-"));
writeFileSync(join(process.env.PHI_HOME, "config.json"), JSON.stringify({ knobs: { subagents: { closeAfterSeconds: 5 } } }));
const SOON = 61000 + 4000, LATER = 61000 + 6000; // status.json lastUpdate is 61000
const W = await jiti.import("../../plugins/subagents/subagent-widget.ts");
const O = await jiti.import("../../plugins/subagents/open-runs.ts");
const { simplifySubagent, subagentRequest } = await jiti.import("../../plugins/subagents/simple-subagent.ts");
const { subagentLine } = await jiti.import("../../plugins/core/subagent-line.ts");
const { subagentConsistency } = await import("../../scripts/doctor.mjs");
const { hostServices } = await import("../../plugins/shared/host-services.ts");
const { hostEvents } = await import("../helpers/host-events.mjs");
// Under Phi the host lends the knobs (the plugin passes them to openJobs); without Phi openJobs uses the defaults (60 s).
const KNOBS = hostServices({ events: hostEvents() }).readConfig?.().knobs;
assert.equal(KNOBS?.subagents?.closeAfterSeconds, 5, "the installed host reads this PHI_HOME's knob");

function runs(list) {
	const dir = mkdtempSync(join(tmpdir(), "open-")); mkdirSync(join(dir, ".active-runs"));
	for (const [id, s] of Object.entries(list)) {
		mkdirSync(join(dir, id));
		writeFileSync(join(dir, id, "status.json"), JSON.stringify({ runId: id, sessionId: "S", mode: "single", startedAt: 1000, lastUpdate: 61000, steps: [{ agent: "worker", label: "fix the line", status: s.state === "running" ? "running" : "complete", model: "anthropic/claude-opus-5-5" }], ...s }));
		if (s.state === "running") writeFileSync(join(dir, ".active-runs", id), "");
	}
	return dir;
}

test("a finished run is listed as done until it leaves; the live list (footer, tracker, doctor) leaves it out", () => {
	O.clearOpen("S");
	O.markOpen("S", ["a", "b"]);
	const dir = runs({ a: { state: "complete", pid: process.pid }, b: { state: "running", pid: process.pid } });
	assert.deepEqual(W.sessionJobs("S", dir).map(j => j.asyncId), ["b"], "live list: running only");
	const jobs = O.openJobs("S", dir, SOON, KNOBS);
	assert.deepEqual(jobs.map(j => j.asyncId).sort(), ["a", "b"]);
	const rows = W.phoneRows(jobs);
	const done = rows.find(r => r.runId === "a");
	assert.equal(done.running, false);
	assert.equal(done.nextCheckAt, undefined, "a done run is not a wait on the check clock");
	assert.equal(subagentLine(done, 61000 + 59_000), "worker  fix the line  done  1m0s  opus 5.5", "under a minute: no age yet");
	assert.equal(subagentLine(done, 999999), "worker  fix the line  done 15m ago  1m0s  opus 5.5");
	assert.equal(subagentLine(done, 61000 + 19 * 3600_000 + 5), "worker  fix the line  done 19h ago  1m0s  opus 5.5");
	assert.equal(subagentLine(done, 61000 + 49 * 3600_000), "worker  fix the line  done 2d ago  1m0s  opus 5.5");
	const mac = W.widgetLines(jobs, { fg: (_c, s) => s, bold: s => s }, 120, 999999).find(l => l.includes("done"));
	assert.equal(mac, "✓ worker  fix the line  done 15m ago  1m0s  opus 5.5", "Mac text is the phone text, ✓ glyph");
	// doctor compares live runs with running rows only: a done row is not a "dead run still shown"
	assert.equal(subagentConsistency("S", ["b"], { rows: rows.filter(r => r.running !== false).length }).ok, true);
});

test("close removes the run; a run revived from it replaces it; session end clears all", () => {
	O.clearOpen("S");
	O.markOpen("S", ["a", "c"]);
	const dir = runs({ a: { state: "complete" }, c: { state: "failed" }, r: { state: "running", pid: process.pid, revivedFrom: "a" } });
	assert.equal(O.closeOpen("S", "a"), "a");
	assert.deepEqual(O.openJobs("S", dir, SOON, KNOBS).map(j => j.asyncId).sort(), ["c", "r"], "a is gone; the live r stays");
	assert.equal(O.closeOpen("S", "nope"), undefined);
	O.markOpen("S", ["a"]);
	assert.deepEqual(O.openJobs("S", dir, SOON, KNOBS).map(j => j.asyncId).sort(), ["c", "r"], "the revived run takes the done run's place");
	O.clearOpen("S");
	assert.deepEqual(O.openJobs("S", runs({ a: { state: "complete" } }), undefined, KNOBS), [], "session end: no done rows left");
});

test("close is a public action; steer on a done run resumes it with the message and returns the reply receipt", async () => {
	assert.deepEqual(subagentRequest({ action: "close", id: "a" }), { action: "close", id: "a" });
	assert.throws(() => subagentRequest({ action: "close" }));
	const calls = [];
	const base = { name: "subagent", parameters: {}, execute: async (_id, p) => {
		calls.push(p);
		if (p.action === "steer") return { isError: true, content: [{ type: "text", text: "Async run 'a' is complete and cannot be steered; steering requires state \"running\"." }] };
		if (p.action === "interrupt") return { content: [{ type: "text", text: "interrupted" }] };
		return { content: [{ type: "text", text: "Revived single subagent from a.\nRevived run: r" }] };
	} };
	let closed = [];
	const tool = simplifySubagent(base, undefined, undefined, (id, live) => { closed.push([id, live]); return id === "a" ? { id: "a", live: false } : id === "b" ? { id: "b", live: true } : undefined; });
	const out = await tool.execute("t", { action: "steer", id: "a", message: "also fix b" }, undefined, undefined, {});
	assert.deepEqual(calls, [{ action: "steer", id: "a", message: "also fix b" }, { action: "resume", id: "a", message: "also fix b" }]);
	assert.match(out.content[0].text, /Revived run: r/);
	calls.length = 0;
	const c = await tool.execute("t", { action: "close", id: "a" }, undefined, undefined, {});
	assert.deepEqual(calls, [], "a done run closes without touching the child");
	assert.match(c.content[0].text, /Closed a/);
	await tool.execute("t", { action: "close", id: "b" }, undefined, undefined, {});
	assert.deepEqual(calls, [{ action: "interrupt", id: "b" }], "closing a running run stops it");
	const miss = await tool.execute("t", { action: "close", id: "zz" }, undefined, undefined, {});
	assert.equal(miss.isError, true);
});

// 4u for brook, 11-12: status without an id is one line per OPEN run (done/paused too), like Codex list_agents:
// `id8  role  state  age  task`. No paths, no "Commands:" footer; `status id=…` keeps the full detail.
test("status with no id lists every open run in one line each; done and paused runs included", async () => {
	const now = 1000 + 5 * 60_000;
	const jobs = [
		{ asyncId: "a1b2c3d4-0000", status: "running", startedAt: 1000, updatedAt: now, steps: [{ agent: "worker", label: "fix the steer bug", status: "running" }] },
		{ asyncId: "e5f6a7b8-1111", status: "complete", startedAt: 1000, updatedAt: 1000 + 2 * 60_000, steps: [{ agent: "scout", label: "where is the footer rule", status: "completed" }] },
		{ asyncId: "c9d0e1f2-2222", status: "paused", startedAt: 1000, updatedAt: 1000 + 60_000, steps: [{ agent: "worker", label: "draft the docs", status: "paused" }] },
	];
	assert.deepEqual(O.compactStatus(jobs, now).split("\n"), [
		"a1b2c3d4  worker  running  5m0s  fix the steer bug",
		"e5f6a7b8  scout  done  3m ago  where is the footer rule",
		"c9d0e1f2  worker  paused  4m ago  draft the docs",
	]);
	assert.equal(O.compactStatus([], now), "No open subagent runs.");
	const calls = [];
	const base = { name: "subagent", parameters: {}, execute: async (_id, p) => (calls.push(p), { content: [{ type: "text", text: "full" }] }) };
	const tool = simplifySubagent(base, undefined, undefined, undefined, () => jobs);
	const out = await tool.execute("t", { action: "status" }, undefined, undefined, {});
	assert.deepEqual(calls, [], "the list is Phi's own; upstream's fleet view (paths, Commands:) is not used");
	assert.equal(out.content[0].text.split("\n").length, 3);
	assert.doesNotMatch(out.content[0].text, /\/|Commands:/);
	await tool.execute("t", { action: "status", id: "a1b2" }, undefined, undefined, {});
	assert.deepEqual(calls, [{ action: "status", id: "a1b2", view: "transcript" }], "status id=… keeps the full detail");
});

// Each action's description names the state it leaves the run in (Codex style), and only what the code does.
test("action descriptions say the state each action leaves the run in", async () => {
	const { simpleSubagentParameters, simpleSubagentDescription } = await jiti.import("../../plugins/subagents/simple-subagent.ts");
	const all = JSON.stringify(simpleSubagentParameters) + simpleSubagentDescription;
	assert.match(all, /stop: pauses the run; steer continues it/);
	assert.match(all, /close: removes the run from the open list \(stops it if running\); steer can still continue it/);
	assert.match(all, /steer: a running run gets new guidance; a done or paused run resumes with the message/);
	assert.match(all, /status: no id lists open runs, one line each; with id, the full detail/);
});

test("knob: subagents.closeAfterSeconds, default 60 s, in config.json knobs", async () => {
	const { configDefaults, readConfig } = await jiti.import("../../plugins/core/config.ts");
	assert.equal(configDefaults().knobs.subagents.closeAfterSeconds, 60);
	assert.equal(readConfig().knobs.subagents.closeAfterSeconds, 5, "the test's config.json sets it");
});

test("Mac and phone rows: a finished run (OK, failed, stopped, paused) leaves after the knob; running stays", () => {
	O.clearOpen("S");
	const dir = runs({ a: { state: "complete" }, f: { state: "failed" }, p: { state: "paused" }, s: { state: "stopped" }, r: { state: "running", pid: process.pid } });
	O.markOpen("S", ["a", "f", "p", "s"]);
	const theme = { fg: (_c, x) => x, bold: x => x };
	const soon = O.openJobs("S", dir, SOON, KNOBS);
	assert.deepEqual(soon.map(j => j.asyncId).sort(), ["a", "f", "p", "r", "s"], "within the knob every row shows");
	assert.equal(W.phoneRows(soon).length, 5);
	assert.equal(W.widgetLines(soon, theme, 120, SOON).length, 5);
	const later = O.openJobs("S", dir, LATER, KNOBS);
	assert.deepEqual(later.map(j => j.asyncId), ["r"], "after it: only the running one");
	assert.deepEqual(W.phoneRows(later).map(r => r.runId), ["r"], "phone rows");
	assert.equal(W.widgetLines(later, theme, 120, LATER).filter(l => /done|failed|paused|stopped/.test(l)).length, 0, "Mac lines");
	assert.deepEqual(O.openJobs("S", dir, SOON, KNOBS).map(j => j.asyncId), ["r"], "a run that left does not come back");
});

test("endedAt is the finish time when present", () => {
	O.clearOpen("S");
	const dir = runs({ a: { state: "complete", lastUpdate: 1000, endedAt: 61000 } });
	O.markOpen("S", ["a"]);
	assert.deepEqual(O.openJobs("S", dir, SOON, KNOBS).map(j => j.asyncId), ["a"]);
	assert.deepEqual(O.openJobs("S", dir, LATER, KNOBS), []);
});

test("the plugin ticks while finished rows show; steer on a run that left still resumes it", async () => {
	const src = readFileSync(new URL("../../plugins/subagents/index.ts", import.meta.url), "utf8");
	assert.match(src, /jobs\.length \|\| shown\.length \? LINE_TICK_MS/, "a done row is redrawn each second so it leaves on time");
	const dir = runs({ ok: { state: "complete" }, bad: { state: "failed" } });
	O.clearOpen("S"); O.markOpen("S", ["ok", "bad"]);
	assert.deepEqual(O.openJobs("S", dir, LATER, KNOBS), []);
	const calls = [];
	const base = { name: "subagent", parameters: {}, execute: async (_id, p) => { calls.push(p); if (p.action === "steer") throw new Error("Async run 'ok' is complete and cannot be steered; steering requires state \"running\"."); return { content: [{ type: "text", text: "Revived run: r2" }] }; } };
	const tool = simplifySubagent(base, undefined, undefined, id => O.closeOpen("S", id) ? { id, live: false } : undefined, () => O.openJobs("S", dir, LATER, KNOBS));
	const out = await tool.execute("t", { action: "steer", id: "ok", message: "one more thing" }, undefined, undefined, {});
	assert.deepEqual(calls.map(c => c.action), ["steer", "resume"], "steer never asks the open list");
	assert.match(out.content[0].text, /Revived run: r2/);
});

test("a workflow resumed under a new run id: old and new wrappers and all children leave by finish time", () => {
	const dir = runs({ k1: { state: "complete" }, k2: { state: "complete" } });
	const wrap = (id, state, extra = {}) => { mkdirSync(join(dir, id), { recursive: true }); writeFileSync(join(dir, id, "status.json"), JSON.stringify({ runId: id, sessionId: "S", mode: "workflow", state, startedAt: 1000, lastUpdate: 61000, steps: ["k1", "k2"].map(k => ({ agent: "scout", runId: k, status: "complete" })), ...extra })); };
	wrap("wfOld", "stopped"); wrap("wfNew", "complete", { revivedFrom: "wfOld" });
	O.clearOpen("S"); O.markOpen("S", ["wfOld", "wfNew", "k1", "k2"]);
	assert.ok(O.openJobs("S", dir, SOON, KNOBS).length, "shows just after it finished");
	assert.deepEqual(O.openJobs("S", dir, LATER, KNOBS), [], "gone after the knob: no 'done 20m ago' forever");
	// A child that finished later than the workflow's last update keeps its own clock.
	O.markOpen("S", ["wfNew"]);
	writeFileSync(join(dir, "k1", "status.json"), JSON.stringify({ runId: "k1", sessionId: "S", mode: "single", state: "complete", startedAt: 1000, lastUpdate: LATER }));
	assert.deepEqual(O.openJobs("S", dir, LATER, KNOBS), [], "the workflow left, so its children are not pulled in");
});

test("two reloads over one running child: one row for the child, however many wrappers the reloads left", async () => {
	const { widgetRows } = await import("../../plugins/subagents/subagent-widget.ts");
	const kid = { asyncId: "kid", mode: "single", status: "running", startedAt: 1000, steps: [{ agent: "worker", task: "build the database", status: "running" }] };
	const wrap = (id, status, startedAt) => ({ asyncId: id, mode: "workflow", status, startedAt, steps: [{ agent: "worker", runId: "kid", status: "running", task: "build the database" }] });
	const rows = widgetRows([kid, wrap("w1", "stopped", 1000), wrap("w2", "stopped", 2000), wrap("w3", "running", 3000)]);
	assert.equal(rows.length, 1, JSON.stringify(rows.map(r => r.runId)));
	assert.equal(rows[0].runId, "w3", "the live wrapper draws it");
	assert.equal(rows[0].job.status, "running");
	// All wrappers stopped (no live one): still one row, from the newest.
	assert.deepEqual(widgetRows([kid, wrap("w1", "stopped", 1000), wrap("w2", "stopped", 2000)]).map(r => r.runId), ["w2"]);
	// A wrapper with its own second child keeps that child's row.
	const two = { ...wrap("w1", "stopped", 1000), steps: [{ agent: "worker", runId: "kid", status: "running" }, { agent: "scout", runId: "solo", status: "running", task: "look" }] };
	assert.deepEqual(widgetRows([kid, two, wrap("w3", "running", 3000)]).map(r => [r.runId, r.agent]), [["w1", "scout"], ["w3", "worker"]]);
});

test("without Phi (no knobs given) a finished row stays the default 60 s", () => {
	const dir = runs({ a: { state: "complete" } });
	O.clearOpen("S"); O.markOpen("S", ["a"]);
	assert.deepEqual(O.openJobs("S", dir, LATER).map(j => j.asyncId), ["a"], "6 s after: still shown");
	assert.deepEqual(O.openJobs("S", dir, 61000 + 61_000).map(j => j.asyncId), [], "past 60 s: gone");
});
