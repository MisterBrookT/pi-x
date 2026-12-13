// @area agents @speed commit
// brook 12-13 (docs/agents.md, build step 1): "the agents extension reads PHI_AGENT at session start and applies the role
// (prompt replace/append, tools allowlist, model, thinking); /agent <role> in a running session. With no workflow, nothing
// changes: every session is plain pi."
import test from "node:test";
import assert from "node:assert/strict";
import registerAgents from "../../plugins/agents/index.ts";
import agentsConfig from "../../agents.config.ts";
import { promptText } from "../../plugins/agents/config.ts";

const ALL = ["read", "bash", "edit", "write", "web_search", "fetch_content", "chat", "finish"];
const MODELS = [{ provider: "phi-anthropic", id: "claude-opus-5-5" }, { provider: "phi-anthropic", id: "claude-sonnet-5" }];

function fakePi({ entries = [], roles = agentsConfig, auth = true } = {}) {
	const handlers = new Map(), commands = new Map(), tools = new Map(), notes = [], appended = [];
	const s = { tools: [...ALL], model: MODELS[1], thinking: "high" };
	const known = () => [...ALL, ...tools.keys()];
	const pi = {
		on: (n, h) => handlers.set(n, h),
		registerCommand: (n, c) => commands.set(n, c),
		registerTool: (t) => { tools.set(t.name, t); if (t.defaultActive !== false && !s.tools.includes(t.name)) s.tools.push(t.name); },
		getActiveTools: () => [...s.tools],
		setActiveTools: (t) => { s.tools = t.filter(x => known().includes(x)); },
		setModel: async (m) => { if (auth) s.model = m; return auth; },
		setThinkingLevel: (l) => { s.thinking = l; },
		appendEntry: (customType, data) => { appended.push({ customType, data }); entries.push({ type: "custom", customType, data }); },
	};
	registerAgents(pi, async () => roles, { hub: async () => { throw new Error("no hub in this test"); }, on: () => false });
	const ctx = {
		get model() { return s.model; },
		modelRegistry: { getAll: () => MODELS, find: (p, id) => MODELS.find(m => m.provider === p && m.id === id) },
		sessionManager: { getEntries: () => entries },
		ui: { notify: (m, level) => notes.push({ m, level }) },
	};
	const prompt = () => { const ev = { systemPromptOptions: { cwd: "/", appendSystemPrompt: "user append" } }; handlers.get("before_agent_start")(ev); return ev.systemPromptOptions; };
	return { s, ctx, notes, appended, prompt, start: () => handlers.get("session_start")({}, ctx), command: (a) => commands.get("agent").handler(a, ctx), commands };
}

const withEnv = async (v, f) => { const old = process.env.PHI_AGENT; if (v === undefined) delete process.env.PHI_AGENT; else process.env.PHI_AGENT = v; try { return await f(); } finally { if (old === undefined) delete process.env.PHI_AGENT; else process.env.PHI_AGENT = old; } };

test("no PHI_AGENT: nothing changes (plain pi)", async () => {
	const p = fakePi();
	await withEnv(undefined, () => p.start());
	assert.deepEqual(p.s.tools, ALL); assert.equal(p.s.model.id, "claude-sonnet-5"); assert.equal(p.s.thinking, "high");
	assert.deepEqual(p.prompt(), { cwd: "/", appendSystemPrompt: "user append" });
});

test("PHI_AGENT=orchestrator at start: prompt replaced, tools narrowed to the allowlist, model and thinking set; the env is consumed", async () => {
	const p = fakePi();
	await withEnv("orchestrator", async () => { await p.start(); assert.equal(process.env.PHI_AGENT, undefined, "a pi started from this session's bash is not an orchestrator too"); });
	assert.deepEqual(p.s.tools, ["read", "bash", "chat", "run"], "allowlist; `run` (registered inactive) is turned on by the role");
	assert.equal(p.s.model.id, "claude-opus-5-5"); assert.equal(p.s.thinking, "medium");
	const o = p.prompt();
	assert.equal(o.customPrompt, promptText(agentsConfig.orchestrator)); assert.match(o.customPrompt, /orchestrator/);
	assert.equal(o.appendSystemPrompt, "user append", "replace swaps pi's base prompt only");
	assert.deepEqual(p.appended, [{ customType: "phi-agent", data: { role: "orchestrator" } }], "kept for /reload and resume");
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
	assert.match(p.notes.at(-1).m, /agent: pi\. Roles: pi, orchestrator, researcher, worker, reviewer/);
	await p.command("critic");
	assert.equal(p.notes.at(-1).level, "error"); assert.match(p.notes.at(-1).m, /no role "critic"/);
	assert.deepEqual(p.appended.map(a => a.data.role), ["worker", "researcher", "pi"]);
	assert.deepEqual((await p.commands.get("agent").getArgumentCompletions("re")).map(c => c.value), ["researcher", "reviewer"]);
});

test("a model without auth or not found: a warning, the session's model stays", async () => {
	const p = fakePi({ auth: false });
	await withEnv("orchestrator", () => p.start());
	assert.equal(p.s.model.id, "claude-sonnet-5"); assert.match(p.notes[0].m, /no auth for claude-opus-5-5/);
	const q = fakePi({ roles: { r: { model: "gpt-9" } } });
	await withEnv("r", () => q.start());
	assert.match(q.notes[0].m, /model gpt-9 not found/);
});
