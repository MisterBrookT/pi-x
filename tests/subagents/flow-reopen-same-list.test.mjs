// @area background/subagents @speed commit
// brook 2026-11-22 (via 4u): closing and reopening a session must show the same subagents. The list is read from the run
// records on disk (status.json + .active-runs, keyed by the session file), so a fresh process sees the live runs again.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sessionJobs } from "../../plugins/subagents/subagent-widget.ts";
import { clearOpen, openJobs } from "../../plugins/subagents/open-runs.ts";

test("reopen: a fresh session start lists the same live runs as before the close", t => {
	const dir = mkdtempSync(join(tmpdir(), "phi-reopen-")); t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
	const session = "/s/4u.jsonl", other = "/s/other.jsonl";
	mkdirSync(join(dir, ".active-runs"));
	const run = (id, sessionId, state = "running") => { mkdirSync(join(dir, id)); writeFileSync(join(dir, ".active-runs", id), ""); writeFileSync(join(dir, id, "status.json"), JSON.stringify({ runId: id, sessionId, state, pid: process.pid, startedAt: 1, steps: [{ agent: "worker" }] })); };
	run("aaa", session); run("bbb", session); run("ccc", other);
	const before = openJobs(session, dir).map(j => j.asyncId);
	clearOpen(session); // the close: in-memory open list gone, as in a new process
	const after = openJobs(session, dir).map(j => j.asyncId);
	assert.deepEqual(after, before);
	assert.deepEqual(after.sort(), ["aaa", "bbb"]);
	assert.deepEqual(sessionJobs(session, dir).map(j => j.asyncId).sort(), ["aaa", "bbb"]);
});
