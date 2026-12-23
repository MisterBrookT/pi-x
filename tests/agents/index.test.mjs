// @area agents @speed commit
// brook 12-13 (docs/agents.md, build step 1): "the agents extension reads PHI_AGENT at session start and applies the role
// (prompt replace/append, tools allowlist, model, thinking); /agent <role> in a running session. With no workflow, nothing
// changes: every session is plain pi."
import test from "node:test";
import { EventEmitter } from "node:events";
import assert from "node:assert/strict";
import { mkdtempSync as mkAgentDir } from "node:fs";
import { tmpdir as agentTmp } from "node:os";
import { join as agentJoin } from "node:path";
// An isolated Pi agent dir: brook's own settings.json enabledModels must not scope these fake models out.
process.env.PI_CODING_AGENT_DIR = mkAgentDir(agentJoin(agentTmp(), "phi-agents-index-"));
import registerAgents from "../../plugins/agents/index.ts";
import agentsConfig from "./fixtures/roles.mjs";
import { loadAgents } from "../../plugins/agents/config.ts";

const ALL = ["read", "bash", "edit", "write", "web_search", "fetch_content", "chat", "finish"];
const MODELS = [{ provider: "phi-anthropic", id: "claude-opus-5-5" }, { provider: "phi-anthropic", id: "claude-sonnet-5" }, { provider: "phi-codex", id: "gpt-6.3-astra" }];

function fakePi({ entries = [], roles = agentsConfig, auth = true } = {}) {
	const handlers = new Map(), commands = new Map(), tools = new Map(), notes = [], appended = [];
	const s = { tools: [...ALL], model: MODELS[1], thinking: "high" };
	const known = () => [...ALL, ...tools.keys()];
	const pi = {
		events: new EventEmitter(),
		on: (n, h) => handlers.set(n, h),
		registerCommand: (n, c) => commands.set(n, c),
		registerTool: (t) => { tools.set(t.name, t); if (t.defaultActive !== false && !s.tools.includes(t.name)) s.tools.push(t.name); },
		getActiveTools: () => [...s.tools],
		setActiveTools: (t) => { s.tools = t.filter(x => known().includes(x)); },
		setModel: async (m) => { if (auth) s.model = m; return auth; },
		setThinkingLevel: (l) => { s.thinking = l; },
		appendEntry: (customType, data) => { appended.push({ customType, data }); entries.push({ type: "custom", customType, data }); },
		getSessionName: () => "Tool",
	};
	registerAgents(pi, async () => roles, { hub: async () => { throw new Error("no hub in this test"); }, on: () => false });
	const ctx = {
		get model() { return s.model; },
		modelRegistry: { getAll: () => MODELS, find: (p, id) => MODELS.find(m => m.provider === p && m.id === id) },
		sessionManager: { getEntries: () => entries },
		ui: { notify: (m, level) => notes.push({ m, level }) },
	};
	const prompt = () => { const ev = { systemPromptOptions: { cwd: "/", appendSystemPrompt: "user append" } }; handlers.get("before_agent_start")(ev); return ev.systemPromptOptions; };
	return { events: pi.events, s, ctx, notes, appended, prompt, start: () => handlers.get("session_start")({}, ctx), command: (a) => commands.get("agent").handler(a, ctx), commands, input: (text) => handlers.get("input")({ text }, ctx) };
}

const withEnv = async (v, f) => { const child = process.env.PI_SUBAGENT_CHILD; delete process.env.PI_SUBAGENT_CHILD; /* a test run inside a subagent must not skip the plain pick */ try { return await withAgentEnv(v, f); } finally { if (child !== undefined) process.env.PI_SUBAGENT_CHILD = child; } };
const withAgentEnv = async (v, f) => { const old = process.env.PHI_AGENT; if (v === undefined) delete process.env.PHI_AGENT; else process.env.PHI_AGENT = v; try { return await f(); } finally { if (old === undefined) delete process.env.PHI_AGENT; else process.env.PHI_AGENT = old; } };

test("role tools query reports only the applied policy, never guessed or mutable permissions", async () => {
	const query = p => { const q = {}; p.events.emit("phi:role-tools:query", q); return q; };
	for (const name of ["unknown", "constructor", "desk", "restricted"]) {
		const roles = { desk: {}, restricted: { tools: ["read"] } };
		const p = fakePi({ roles, entries: [{ type: "custom", customType: "phi-agent", data: { role: name } }] });
		assert.deepEqual(query(p), {});
		await withEnv(undefined, () => p.start());
		if (name === "restricted") {
			assert.deepEqual(query(p), { role: name, tools: ["read"] });
			query(p).tools.push("edit");
			assert.deepEqual(query(p).tools, ["read"]);
		} else assert.deepEqual(query(p), name === "desk" ? { role: name, tools: null } : { role: name });
	}
});

test("no PHI_AGENT in a session with messages: nothing changes (plain pi)", async () => {
	const p = fakePi({ entries: [{ type: "message" }] });
	await withEnv(undefined, () => p.start());
	assert.deepEqual(p.s.tools, ALL); assert.equal(p.s.model.id, "claude-sonnet-5"); assert.equal(p.s.thinking, "high");
	assert.deepEqual(p.prompt(), { cwd: "/", appendSystemPrompt: "user append" });
});

// brook 12-14: "Session role meta (an area session: ML, Tool, Learn) leads the long-lived sessions of its area. Replace
// the orchestrator role with meta; keep the full toolset (it may start subagents); one shared prompt; the area comes from
// the session name and its child sessions on the board, not from the prompt."
test("PHI_AGENT=meta at start: pi's prompt + the role's prompt with the session name, every tool, model claude-opus-5-5 and thinking medium; the env is consumed", async () => {
	table("meta: [phi-anthropic/claude-opus-5-5:medium]\n"); // the scratch table names the role: there is no built-in default list
	const p = fakePi();
	await withEnv("meta", async () => { await p.start(); assert.equal(process.env.PHI_AGENT, undefined, "a pi started from this session's bash is not meta too"); });
	assert.deepEqual(p.s.tools, ALL, "full toolset"); assert.equal(p.s.model.id, "claude-opus-5-5"); assert.equal(p.s.thinking, "medium");
	const o = p.prompt();
	assert.equal(o.customPrompt, undefined, "pi's base prompt stays");
	assert.ok(o.appendSystemPrompt.startsWith("user append\n\n## You are a meta session"));
	assert.match(o.appendSystemPrompt, /this session's name \(Tool\)/, "{{session}} = the session name");
	assert.deepEqual(p.appended, [{ customType: "phi-agent", data: { role: "meta" } }], "kept for /reload and resume");
	table(undefined);
});

// No personal definitions are bundled with the extension.
test("with no config the only role is pi: /agent lists it, meta and desk are unknown, pi is plain", async () => {
	const dir = mkdtempSync(join(tmpdir(), "phi-no-roles-")), old = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = dir;
	try {
		const p = fakePi({ roles: await loadAgents() });
		await withEnv(undefined, () => p.start());
		await p.command("");
		assert.match(p.notes.at(-1).m, /^agent: pi\. Roles: pi$/);
		for (const name of ["meta", "desk", "worker"]) { await p.command(name); assert.equal(p.notes.at(-1).level, "error", name); assert.match(p.notes.at(-1).m, new RegExp(`no role "${name}" \\(roles: pi\\)`)); }
		await p.command("pi");
		assert.deepEqual(p.s.tools, ALL); assert.deepEqual(p.prompt(), { cwd: "/", appendSystemPrompt: "user append" });
	} finally { if (old === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = old; }
});

test("/session meta = /agent meta (persisted); /session pi back to plain; bare /session and other text pass through", async () => {
	const p = fakePi();
	await withEnv(undefined, () => p.start());
	assert.deepEqual(await p.input("/session meta"), { action: "handled" });
	assert.match(p.prompt().appendSystemPrompt, /meta session/);
	assert.deepEqual(await p.input("/session pi"), { action: "handled" });
	assert.deepEqual(p.prompt(), { cwd: "/", appendSystemPrompt: "user append" });
	for (const t of ["/session", "/sessions meta", "hello /session meta"]) assert.deepEqual(await p.input(t), { action: "continue" }, t);
	assert.deepEqual(p.appended.map(a => a.data.role), ["meta", "pi"]);
});

test("promptMode append adds to pi's prompt; model inherit keeps the session's model", async () => {
	const p = fakePi({ roles: { r: { prompt: "Be brief.", promptMode: "append", model: "inherit" } } });
	await withEnv("r", () => p.start());
	assert.deepEqual(p.prompt(), { cwd: "/", appendSystemPrompt: "user append\n\nBe brief." });
	assert.equal(p.s.model.id, "claude-sonnet-5"); assert.deepEqual(p.s.tools, ALL);
});

test("a resumed or reloaded session keeps its role from the session entry", async () => {
	const p = fakePi({ entries: [{ type: "custom", customType: "phi-agent", data: { role: "reviewer" } }] });
	await withEnv(undefined, () => p.start());
	assert.deepEqual(p.s.tools, ["read", "bash", "finish"]); assert.equal(p.appended.length, 0);
});

test("/agent <role> switches a running session; /agent pi goes back to every tool; /agent lists roles; unknown role errors", async () => {
	const p = fakePi();
	await withEnv(undefined, () => p.start());
	await p.command("worker");
	assert.deepEqual(p.s.tools, ["read", "bash", "edit", "write", "finish"]);
	assert.match(p.prompt().customPrompt, /worker/);
	await p.command("researcher");
	assert.deepEqual(p.s.tools, ["read", "bash", "web_search", "fetch_content", "finish"], "narrows from the full set, not from the last role");
	await p.command("pi");
	assert.deepEqual(p.s.tools, ALL); assert.equal(p.prompt().customPrompt, undefined);
	await p.command("");
	assert.match(p.notes.at(-1).m, /agent: pi\. Roles: pi, meta, desk, researcher, worker, reviewer/);
	await p.command("ghost");
	assert.equal(p.notes.at(-1).level, "error"); assert.match(p.notes.at(-1).m, /no role "ghost"/);
	assert.deepEqual(p.appended.map(a => a.data.role), ["worker", "researcher", "pi"]);
	assert.deepEqual((await p.commands.get("agent").getArgumentCompletions("re")).map(c => c.value), ["researcher", "reviewer"]);
});

test("a model without auth or not found: a warning, the session's model stays", async () => {
	const p = fakePi({ auth: false, roles: { o: { model: "claude-opus-5-5" } } });
	await withEnv("o", () => p.start());
	assert.equal(p.s.model.id, "claude-sonnet-5"); assert.match(p.notes[0].m, /no auth for claude-opus-5-5/);
	const q = fakePi({ roles: { r: { model: "gpt-9" } } });
	await withEnv("r", () => q.start());
	assert.match(q.notes[0].m, /model gpt-9 not found/);
});

// brook 12-18: "choose the model by role from one config table he edits": ~/.phi/models.yaml (here the temp PHI_HOME),
// set only when a role is newly taken; /reload and resume keep a /model pick.
import { mkdtempSync, writeFileSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tempKnobsHome } from "../helpers/knobs-file.mjs";
const table = (t) => { const f = join(tempKnobsHome(), "models.yaml"); if (t === undefined) rmSync(f, { force: true }); else writeFileSync(f, t); };

test("12-18 brook: the models.yaml table drives desk/meta/plain picks; an unavailable first entry falls to the next", async () => {
	table("meta:\n  - phi-anthropic/claude-nope:high\n  - phi-codex/gpt-6.3-astra:minimal\nplain: [phi-anthropic/claude-opus-5-5:xhigh]\n");
	const m = fakePi();
	await withEnv("meta", () => m.start());
	assert.equal(m.s.model.id, "gpt-6.3-astra"); assert.equal(m.s.thinking, "minimal");
	const fresh = fakePi();
	await withEnv(undefined, () => fresh.start());
	assert.equal(fresh.s.model.id, "claude-opus-5-5", "a brand-new plain session takes table plain"); assert.equal(fresh.s.thinking, "xhigh");
	table("desk: [phi-anthropic/claude-opus-5-5:medium]\n"); // explicit scratch role: no built-in default list exists
	const d = fakePi();
	await withEnv("desk", () => d.start());
	assert.equal(d.s.model.id, "claude-opus-5-5"); assert.equal(d.s.thinking, "medium");
	table(undefined);
	assert.equal(agentsConfig.meta.model, undefined); assert.equal(agentsConfig.desk.thinking, undefined, "the table has them");
	assert.equal(agentsConfig.desk.tools, undefined, "desk keeps the normal session tool inventory");
});

test("12-18 brook: a /reload or resume after /model keeps the picked model", async () => {
	table("meta: [phi-anthropic/claude-opus-5-5:medium]\n");
	const p = fakePi();
	await withEnv("meta", () => p.start());
	assert.equal(p.s.model.id, "claude-opus-5-5");
	p.s.model = MODELS[2]; p.s.thinking = "high"; // /model
	const again = fakePi({ entries: [{ type: "message" }, { type: "custom", customType: "phi-agent", data: { role: "meta" } }] });
	again.s.model = MODELS[2];
	await withEnv(undefined, () => again.start()); // /reload: a fresh extension instance, the saved role
	assert.equal(again.s.model.id, "gpt-6.3-astra"); assert.equal(again.s.thinking, "high");
	assert.match(again.prompt().appendSystemPrompt, /meta session/, "the role itself is still applied");
	table(undefined);
});

test("12-18 brook: a bad models.yaml shows an error and keeps the last valid roles, never defaults", async () => {
	table("meta: [phi-codex/gpt-6.3-astra:minimal]\n");
	const ok = fakePi();
	await withEnv("meta", () => ok.start());
	assert.equal(ok.s.model.id, "gpt-6.3-astra"); assert.equal(ok.s.thinking, "minimal");
	table("meta: nope\n");
	utimesSync(join(tempKnobsHome(), "models.yaml"), new Date(), new Date(Date.now() + 5000)); // a new mtime, so the cached read refreshes
	const p = fakePi();
	await withEnv("meta", () => p.start());
	assert.equal(p.s.model.id, "gpt-6.3-astra", "the last valid pick, not the session's own model or a default"); assert.equal(p.s.thinking, "minimal");
	assert.match(p.notes.find(n => n.level === "error").m, /models\.yaml: meta: must be a list.*keeping the last valid roles/);
	table(undefined);
});
