// @area health @speed commit
// brook 11-13: "can we add measurement for agents? including you. so that later it is more easy to diagnose".
// The question to answer from the log: why did this job take 75 minutes?
import "../account/phi-host.mjs";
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


test("each event kind lands in the log: tool call, model time, waiting, reload, a helper's run and parent", async () => {
	const state = (await import("../../plugins/state/index.ts")).default, usage = (await import("../../plugins/account/turns.ts")).default;
	const { BACKGROUND_STATE_QUERY } = await import("../../plugins/shared/background-state.ts");
	const { pi, h } = fake();
	const { registerServices } = await import("../../plugins/remote/session/services.ts");
	registerServices(pi, [process.cwd()]);
	state(pi); usage(pi);
	pi.events.on(BACKGROUND_STATE_QUERY, s => { s.running = 1; s.subagents = 1; });
	const file = "/s/--w--/2026-10-27T09-17-56-395Z_01a17ca6-eb29-711a-b6c6-db09ddee9aab/22e7747b-5ef0-499e-9a29-eb2a06825458/run-0/session.jsonl";
	const ctx = { cwd: "/w/phi", model: { id: "auto", provider: "phi-auto" }, sessionManager: { getSessionId: () => "helper-1", getSessionFile: () => file } };
	const fire = (n, e = {}) => (h[n] ?? []).forEach(f => f({ type: n, ...e }, ctx));
	fire("session_start", { reason: "startup" }); fire("before_agent_start", { prompt: "the secret prompt text" }); fire("agent_start");
	fire("tool_execution_start", { toolCallId: "t1", toolName: "bash", args: { command: "cd /tmp/x && npm run check -- --token=hunter2" } });
	fire("tool_execution_end", { toolCallId: "t1", toolName: "bash", isError: true, durationMs: 4200.4, result: { content: "secret output" } });
	fire("tool_execution_start", { toolCallId: "t2", toolName: "read", args: { path: "/private/notes.md" } });
	fire("tool_execution_end", { toolCallId: "t2", toolName: "read", isError: false });
	process.env.STATE_EVENTS = events;
	fire("turn_end", { message: { role: "assistant", model: "claude-fable-5-2", provider: "phi-anthropic", durationMs: 9100, stopReason: "stop", usage: { input: 5, output: 7, totalTokens: 12 }, content: [{ type: "text", text: "the secret answer" }] } });
	fire("agent_end"); fire("session_shutdown", { reason: "reload" });
	const rows = read("session", "helper-1"), by = e => rows.filter(x => x.event === e);
	assert.deepEqual([by("started")[0].parent, by("started")[0].run, by("started")[0].child], ["01a17ca6-eb29-711a-b6c6-db09ddee9aab", "22e7747b-5ef0-499e-9a29-eb2a06825458", 0]);
	const [t1, t2] = by("tool");
	assert.deepEqual([t1.tool, t1.label, t1.ms, t1.ok], ["bash", "npm run check", 4200, false]);
	assert.deepEqual([t2.tool, t2.label, t2.ok], ["read", undefined, true]); assert.ok(t2.ms >= 0);
	assert.equal(by("turn")[0].ms, 9100); assert.equal(by("turn")[0].model, "claude-fable-5-2");
	assert.deepEqual(by("idle")[0].open, ["job", "subagent"]);
	assert.equal(by("reload")[0].midTurn, false); assert.equal(by("ended").length, 0, "a reload does not end the session (brook 12-24)");
	assert.doesNotMatch(readFileSync(pathOf("session", "helper-1"), "utf8"), /secret|hunter2|private|notes\.md/, "no prompt, answer, output, path or argument");
});