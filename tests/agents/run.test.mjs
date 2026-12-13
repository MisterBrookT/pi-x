// @area agents @speed commit
// brook 12-14 (docs/agents.md, build step 4): triggers. `/run <workflow> <goal>` in any session (it becomes the parent),
// a `run` tool, and "Run workflow…" in the command palette listing workflows with their description. A subagent reports
// with `finish` (its token from PHI_RUN).
import test from "node:test";
import assert from "node:assert/strict";
import { parseRun, runAction, OFF } from "../../plugins/agents/run.ts";
import registerAgents from "../../plugins/agents/index.ts";
import agents from "../../agents.config.ts";
import keymap from "../../plugins/remote/web/core/js/14-keymap.ts";
import piece from "../../plugins/agents/web/run-workflow.ts";
import { web } from "../../plugins/agents/web.ts";
import { piSession, say, call } from "../helpers/pi-session.mjs";

test("/run arguments", () => {
	assert.deepEqual(parseRun(""), { action: "list" });
	assert.deepEqual(parseRun(`build "add a --json flag"`), { action: "start", workflow: "build", goal: "add a --json flag" });
	assert.deepEqual(parseRun("build add a flag"), { action: "start", workflow: "build", goal: "add a flag" });
	assert.deepEqual(parseRun("status build-1"), { action: "status", id: "build-1" });
	assert.deepEqual(parseRun("answer build-1 again"), { action: "answer", id: "build-1", option: "again" });
	assert.deepEqual(parseRun("cancel build-1"), { action: "cancel", id: "build-1" });
});

test("start sends the parent and folder; the hub's error comes back as said; off reaches nothing", async () => {
	const sent = [];
	const hub = async (path, body) => { sent.push({ path, body }); return body.workflow === "nope" ? { status: 404, body: { error: "no workflow \"nope\"" } } : { status: 200, body: { id: "build-1", at: "research" } }; };
	const ok = await runAction(hub, { action: "start", workflow: "build", goal: "g", parent: "p1", cwd: "/r", by: "command" }, () => true);
	assert.equal(ok.ok, true); assert.match(ok.text, /Started build-1/);
	assert.deepEqual(sent[0], { path: "/api/agents/runs", body: { workflow: "build", goal: "g", parent: "p1", cwd: "/r", by: "command" } });
	assert.deepEqual(await runAction(hub, { action: "start", workflow: "nope", goal: "g", by: "tool" }, () => true), { ok: false, text: "no workflow \"nope\"" });
	sent.length = 0;
	assert.deepEqual(await runAction(hub, { action: "list", by: "command" }, () => false), { ok: false, text: OFF });
	assert.deepEqual(sent, []);
});

test("a subagent (PHI_RUN) gets `finish`, which posts its token and result; PHI_RUN is consumed", async (t) => {
	process.env.PHI_RUN = "build-1:research:t3";
	const posts = [];
	const hub = async (path, body) => { posts.push({ path, body }); return { status: 200, body: {} }; };
	const h = await piSession(t, ({ index }) => index === 0 ? call("finish", { result: { tasks: ["a"] } }) : say("done"), { tools: null, extensions: [pi => registerAgents(pi, async () => agents, { hub, on: () => true })] });
	assert.equal(process.env.PHI_RUN, undefined, "a pi started from this session's bash is no subagent");
	assert.ok(h.session.getActiveToolNames().includes("finish"));
	await h.session.prompt("go");
	assert.deepEqual(posts, [{ path: "/api/agents/runs/build-1/finish", body: { token: "t3", result: { tasks: ["a"] } } }]);
	const r = h.session.messages.find(m => m.role === "toolResult" && m.toolName === "finish");
	assert.match(r.content[0].text, /Recorded/);
});

test("palette: Run workflow… joins the keymap after the table with no key clash", () => {
	assert.deepEqual(web.js.map(p => p.after), ["core/js/14-keymap.ts"]);
	const api = new Function("localStorage", "addEventListener", "document", keymap + "\nreturn {KEYMAP,keyConflicts,keyRun,keyAdd};")({}, undefined, undefined);
	new Function("keyAdd", "keyRun", "document", "api", "current", "paletteOpen", "composerStatus", piece)(api.keyAdd, api.keyRun, { documentElement: { dataset: {} } }, null, null, null, null);
	assert.ok(api.KEYMAP.some(x => x.id === "runWorkflow" && x.label === "Run workflow…" && x.scope === "global" && x.at === "chat"), "a chat action: the new page hands it to the chat tab in front, so its session is the parent");
	assert.deepEqual(api.keyConflicts(), []);
});

test("palette: lists each workflow with its description and starts a run for the open session; off only says so", async () => {
	const keyRun = {}, opened = [], said = [], posts = [];
	let on = true;
	const api = async (path, opts) => {
		if (path === "/api/agents/workflows") return on ? { on: true, workflows: [{ name: "build", description: "Research, 2 workers, review" }] } : { on: false, workflows: [] };
		posts.push({ path, body: JSON.parse(opts.body) }); return { id: "build-9" };
	};
	const run = new Function("keyAdd", "keyRun", "document", "api", "current", "paletteOpen", "composerStatus", "prompt", piece);
	run(() => {}, keyRun, { documentElement: { dataset: {} } }, api, { id: "s1", cwd: "/repo" }, items => { opened.push(items); }, t => said.push(t), () => "make it faster");
	keyRun.runWorkflow();
	await new Promise(r => setTimeout(r, 10));
	assert.deepEqual(opened[0].map(i => i.title), ["build: Research, 2 workers, review"]);
	opened[0][0].handler();
	await new Promise(r => setTimeout(r, 10));
	assert.deepEqual(posts, [{ path: "/api/agents/runs", body: { workflow: "build", goal: "make it faster", parent: "s1", cwd: "/repo", by: "page" } }]);
	assert.deepEqual(said, ["Started build-9"]);
	on = false; keyRun.runWorkflow();
	await new Promise(r => setTimeout(r, 10));
	assert.match(said.at(-1), /Workflows are off/); assert.equal(opened.length, 1);
});
