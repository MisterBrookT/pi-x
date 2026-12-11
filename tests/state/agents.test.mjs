// @area health @speed commit
// brook 2026-12-11: "every extra extension like subagents should move to phi-brook": these cases moved from phi's tests/state/agents.test.mjs with the plugins they test.
// @passes-on-base repo split 3b (2026-12-10): personal-plugin cases moved to phi-personal; the base cases are unchanged
// brook 11-13: "can we add measurement for agents? including you. so that later it is more easy to diagnose".
// The question to answer from the log: why did this job take 75 minutes?
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, utimesSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const events = mkdtempSync(join(tmpdir(), "agents-"));
process.env.STATE_EVENTS = events;
const { emit, read, pathOf } = await import("../../state/index.ts");
const { commandLabel, isTest, report, reportLines, find, todayLines, prune, KEEP_DAYS } = await import("../../state/agents.ts");
const { run, when } = await import("../../scripts/agents.mjs");


const fake = () => {
	const h = {}, bus = {};
	const pi = { on: (n, f) => { (h[n] ??= []).push(f); }, getSessionName: () => "phi-ui", events: { emit: (n, d) => (bus[n] ?? []).forEach(f => f(d)), on: (n, f) => { (bus[n] ??= []).push(f); } } };
	return { pi, h, bus };
};

test("a write that fails never breaks the turn", async () => {
	const state = (await import("../../plugins/state/index.ts")).default;
	const { pi, h } = fake();
	state(pi, { emit: () => { throw new Error("disk full"); } });
	const ctx = { sessionManager: { getSessionId: () => "s-fail" } };
	for (const n of ["session_start", "agent_start", "tool_execution_start", "tool_execution_end", "agent_end", "session_shutdown"]) assert.doesNotThrow(() => h[n].forEach(f => f({ toolCallId: "x", args: { command: {} } }, ctx)), n);
});

// The fixture: a 75-minute job. 10:00 start; a 40 min test run; a reload mid-turn; 20 min waiting on a helper.
const T0 = Date.parse("2026-11-13T10:00:00") / 1000, at = min => T0 + min * 60;
const put = (id, min, event, fields = {}) => emit("session", id, event, { ts: at(min), fields });
function job(id = "job-75") {
	put(id, 0, "started", { name: "phi-ui" }); put(id, 0, "busy");
	put(id, 2, "turn", { model: "fable", account: "a", ms: 120_000 });
	put(id, 42, "tool", { tool: "bash", label: "npm run check", ms: 40 * 60_000, ok: false });
	put(id, 43, "tool", { tool: "bash", label: "git commit", ms: 30_000, ok: true });
	put(id, 44, "tool", { tool: "read", ms: 1_000, ok: true });
	put(id, 45, "reload", { midTurn: true }); put(id, 45, "ended"); put(id, 45, "started", { name: "phi-ui", reason: "reload" }); put(id, 45, "busy");
	put(id, 50, "turn", { model: "opus", account: "b", ms: 300_000, stop: "error" });
	put(id, 55, "idle", { open: ["subagent"] });
	put(id, 75, "busy"); put(id, 76, "turn", { model: "opus", account: "b", ms: 60_000 }); put(id, 77, "idle");
	return id;
}





