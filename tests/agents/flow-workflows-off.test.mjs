// @area agents @speed pr
// brook 12-14: "the workflow path must be careful and opt-in. With no recipe nothing changes: the `subagent` tool keeps
// using pi-subagents exactly as today. Workflows run only when someone explicitly starts one, behind a setting
// `agents.workflows` that defaults to OFF; with it off, /run and the run tool say 'workflows are off' and do nothing, and
// the hub starts no run machinery. A test proves: setting off -> no run store, no timer, no new sessions, subagent unchanged."
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { startRemoteHub } from "../../plugins/remote/hub/remote-hub.ts";
import { agentsHub } from "../../plugins/agents/hub.ts";
import { workflowsOn } from "../../plugins/agents/settings.ts";
import { OFF } from "../../plugins/agents/run.ts";
import registerAgents from "../../plugins/agents/index.ts";
import { host } from "../../plugins/agents/host.ts";
import agents from "./fixtures/roles.mjs";
import { piSession, say, call } from "../helpers/pi-session.mjs";

process.env.PHI_HOME = mkdtempSync(join(tmpdir(), "phi-workflows-off-"));
const token = "o".repeat(40);

test("agents.workflows defaults to off", () => {
	assert.equal(workflowsOn(), false);
});

test("off: the hub creates no runner, no run store, no timer, starts no session; every run route says workflows are off", async (t) => {
	const started = [], runners = [];
	const sessions = { start: async l => { started.push(l); }, list: async () => new Set(), stop: async () => {} };
	const hub = await startRemoteHub({ token, port: 0, transports: [], plugins: [agentsHub({ sessions, onRunner: r => runners.push(r) })] });
	t.after(() => hub.close());
	const api = (method, path, body) => fetch(`http://127.0.0.1:${hub.port}${path}`, { method, headers: { authorization: `Bearer ${token}` }, body: body && JSON.stringify(body) }).then(async r => ({ status: r.status, body: await r.json() }));
	assert.deepEqual((await api("GET", "/api/agents/workflows")).body, { on: false, workflows: [] });
	for (const [m, p, b] of [["POST", "/api/agents/runs", { workflow: "build", goal: "x" }], ["GET", "/api/agents/runs"], ["POST", "/api/agents/runs/build-1/finish", { token: "t1", result: {} }], ["POST", "/api/agents/runs/build-1/answer", { option: "stop" }], ["POST", "/api/agents/runs/build-1/cancel"]]) {
		const r = await api(m, p, b);
		assert.equal(r.status, 403, p); assert.match(r.body.error, /workflows are off/);
	}
	assert.deepEqual(runners, [], "no runner (so no timer, no tmux watch)");
	assert.deepEqual(started, [], "no session");
	assert.equal(existsSync(join(process.env.PHI_HOME, "runs")), false, "no run store");
});

test("off: /run and the run tool say workflows are off and reach no hub; a plain session's tools are unchanged; no finish tool", async (t) => {
	let calls = 0;
	const hub = async () => { calls++; return { status: 200, body: {} }; };
	const notes = [];
	const h = await piSession(t, ({ index }) => index === 0 ? call("run", { action: "start", workflow: "build", goal: "x" }) : say("ok"), {
		tools: null, extensions: [pi => { pi.on("session_start", (_e, ctx) => { const n = ctx.ui.notify; ctx.ui.notify = (m, l) => { notes.push(m); return n?.call(ctx.ui, m, l); }; }); }, pi => registerAgents(pi, async () => agents, { host: host(pi), hub })],
	});
	const active = h.session.getActiveToolNames();
	assert.ok(!active.includes("run"), "`run` is registered inactive");
	assert.ok(!h.session.getAllTools().some(x => x.name === "finish"), "`finish` exists only in a subagent");
	await h.session.prompt("/run build make x");
	assert.deepEqual(notes, [OFF]); assert.equal(calls, 0);
	// The run tool, for a role that turns it on: the same answer.
	h.session.setActiveToolsByName([...active, "run"]);
	await h.session.prompt("go");
	const result = h.session.messages.find(m => m.role === "toolResult" && m.toolName === "run");
	assert.equal(result.content[0].text, OFF); assert.equal(result.isError, true);
	assert.equal(calls, 0, "nothing reached the hub");
	assert.deepEqual(h.extensionErrors, []);
});

test("the subagent tool (pi-subagents) is the same with the agents extension loaded", async (t) => {
	const subagents = resolve("plugins/subagents/index.ts"); // through Pi's own loader, as Pi loads it
	const tool = async (extensions) => {
		const h = await piSession(t, () => say("ok"), { tools: null, extensions, extensionPath: subagents });
		const s = h.session.getAllTools().find(x => x.name === "subagent");
		return { active: h.session.getActiveToolNames().sort(), subagent: s && { description: s.description, parameters: JSON.stringify(s.parameters) } };
	};
	const without = await tool([]);
	const withAgents = await tool([pi => registerAgents(pi, async () => agents, { host: host(pi), hub: async () => { throw new Error("no hub"); } })]);
	assert.ok(without.subagent, "pi-subagents registers `subagent`");
	assert.deepEqual(withAgents, without);
});
