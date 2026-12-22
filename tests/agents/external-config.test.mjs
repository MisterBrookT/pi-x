// @area agents @speed commit
// External definitions and relative prompts reload without a release. An empty agent directory gives plain Pi.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { lintWorkflows } from "../../plugins/agents/lint.ts";
import { render } from "../../plugins/agents/values.ts";
import registerAgents from "../../plugins/agents/index.ts";
import { agentsHub } from "../../plugins/agents/hub.ts";
import { agentDir, loadAgents, loadWorkflows, promptText } from "../../plugins/agents/config.ts";

const tmp = () => mkdtempSync(join(tmpdir(), "phi-role-config-"));
const put = (dir, name, text) => { mkdirSync(join(dir, ...name.split("/").slice(0, -1)), { recursive: true }); writeFileSync(join(dir, name), text); };
const withAgentDir = async (dir, f) => { const old = process.env.PI_CODING_AGENT_DIR; process.env.PI_CODING_AGENT_DIR = dir; try { return await f(); } finally { if (old === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = old; } };
const WF = `export default { quick: { description: "one step", start: "a", states: { a: { agent: "scribe", next: "done", timeout: "5m", idle: "1m", catch: "failed" }, done: { end: "done" }, failed: { end: "failed" } } } };`;

test("the config dir is PI_CODING_AGENT_DIR, else ~/.pi/agent", async () => {
	await withAgentDir("/x/agent", () => assert.equal(agentDir(), "/x/agent"));
	const old = process.env.PI_CODING_AGENT_DIR; delete process.env.PI_CODING_AGENT_DIR;
	try { assert.match(agentDir(), /\.pi[\\/]agent$/); } finally { process.env.PI_CODING_AGENT_DIR = old; }
});

test("no external files: only plain pi and no workflows", async () => {
	await withAgentDir(tmp(), async () => {
		assert.deepEqual(await loadAgents(), { pi: {} });
		assert.deepEqual(await loadWorkflows(), {});
	});
});

test("the documented agent and workflow examples load together and render configured goal fields", async () => {
	const dir = tmp(), docs = readFileSync(new URL("../../docs/agents.md", import.meta.url), "utf8");
	for (const name of ["agents.config.ts", "workflows.config.ts"]) {
		const section = docs.split(`## ${name}\n`)[1]?.split("\n## ")[0];
		const code = section?.match(/```ts\n([\s\S]+?)\n```/)?.[1];
		assert.ok(code, `missing ${name} example`);
		put(dir, name, code);
	}
	for (const role of ["meta", "researcher", "worker", "reviewer"]) put(dir, `roles/prompts/${role}.md`, role);
	await withAgentDir(dir, async () => {
		const workflows = await loadWorkflows();
		assert.deepEqual(lintWorkflows(workflows, await loadAgents()), []);
		const workflow = workflows.build;
		const text = render(workflow.states.research.prompt, { goal: "Task: Update docs. Note: Keep tests.", workflow, results: {} });
		assert.match(text, /Update docs\. Note: Keep tests/);
	});
});

test("an external agents.config.ts adds roles and may override pi; its prompts are read relative to it", async () => {
	const dir = tmp();
	put(dir, "agents.config.ts", `export default { scribe: { prompt: "./roles/prompts/scribe.md", promptMode: "append", tools: ["read"] }, worker: { prompt: "Inline worker.", thinking: "high" } };`);
	put(dir, "roles/prompts/scribe.md", "You write things down.\n");
	await withAgentDir(dir, async () => {
		const agents = await loadAgents();
		assert.deepEqual(Object.keys(agents), ["pi", "scribe", "worker"], "built-in pi, then the external ones");
		assert.equal(promptText(agents.scribe), "You write things down.");
		assert.equal(promptText(agents.worker), "Inline worker.");
		assert.equal(agents.worker.tools, undefined);
	});
	put(dir, "agents.config.ts", `export default { pi: { prompt: "Mine.", promptMode: "append" } };`);
	await withAgentDir(dir, async () => assert.equal((await loadAgents()).pi.prompt, "Mine.", "external wins by name, even for pi"));
});

test("an external workflows.config.ts adds workflows and can import node: modules", async () => {
	const dir = tmp();
	put(dir, "workflows.config.ts", `import { fileURLToPath } from "node:url";\nconst X = fileURLToPath(new URL("./x.mjs", import.meta.url));\n${WF.replace(`start: "a"`, `start: X ? "a" : "a"`)}`);
	await withAgentDir(dir, async () => {
		const wfs = await loadWorkflows();
		assert.deepEqual(Object.keys(wfs), ["quick"]);
		assert.equal(wfs.quick.description, "one step");
	});
});

test("an edit applies on the next load with no restart", async () => {
	const dir = tmp();
	put(dir, "agents.config.ts", `export default { scribe: { prompt: "one" } };`);
	await withAgentDir(dir, async () => {
		assert.equal(promptText((await loadAgents()).scribe), "one");
		put(dir, "agents.config.ts", `export default { scribe: { prompt: "two" } };`);
		assert.equal(promptText((await loadAgents()).scribe), "two");
		put(dir, "roles/prompts/s.md", "from file one"); put(dir, "agents.config.ts", `export default { scribe: { prompt: "./roles/prompts/s.md" } };`);
		assert.equal(promptText((await loadAgents()).scribe), "from file one");
		put(dir, "roles/prompts/s.md", "from file two");
		assert.equal(promptText((await loadAgents()).scribe), "from file two", "a prompt file is read each time");
		put(dir, "agents.config.ts", `export default { scribe: { prompt: "three" } };`);
		utimesSync(join(dir, "agents.config.ts"), new Date(), new Date(Date.now() + 5000));
		assert.equal(promptText((await loadAgents()).scribe), "three");
	});
});

test("malformed input throws a message that names the file and the problem", async () => {
	const dir = tmp();
	const bad = async (agents, re) => { put(dir, "agents.config.ts", agents); utimesSync(join(dir, "agents.config.ts"), new Date(), new Date(Date.now() + (bad.n = (bad.n ?? 0) + 1) * 1000)); await assert.rejects(withAgentDir(dir, () => loadAgents()), re); };
	await bad(`export default { a: { prompt: ;`, /agents\.config\.ts/);
	await bad(`export const x = 1;`, /agents\.config\.ts.*export default an object/);
	await bad(`export default [];`, /export default an object/);
	await bad(`export default { a: "text" };`, /role "a" must be an object/);
	await bad(`export default { a: { tols: ["read"] } };`, /role "a": unknown field "tols"/);
	await bad(`export default { a: { tools: "read" } };`, /role "a": tools must be an array of strings/);
	await bad(`export default { a: { promptMode: "add" } };`, /role "a": promptMode must be replace or append/);
	await bad(`export default { a: { thinking: "deep" } };`, /role "a": thinking must be one of/);
	await bad(`export default { a: { prompt: "./roles/prompts/missing.md" } };`, /role "a": prompt file .*missing\.md not found/);
	put(dir, "workflows.config.ts", `export default { w: { states: {} } };`);
	await assert.rejects(withAgentDir(dir, () => loadWorkflows()), /workflows\.config\.ts.*workflow "w": start must be a string/);
	put(dir, "workflows.config.ts", `export default { w: { start: "a", states: { a: 3 } } };`);
	await assert.rejects(withAgentDir(dir, () => loadWorkflows()), /workflow "w": state "a" must be an object/);
	for (const goalFields of ["bad", ["a.*"], ["x", "x"], [1]]) {
		put(dir, "workflows.config.ts", `export default {w: {start:"done", states:{done:{end:"done"}}, goalFields:${JSON.stringify(goalFields)}}}`);
		await assert.rejects(withAgentDir(dir, () => loadWorkflows()), /workflow "w": goalFields/);
	}
});

// ---------------------------------------------------------------------------------------------- the extension
function fakePi() {
	const handlers = new Map(), commands = new Map(), notes = [], s = { tools: ["read", "bash", "edit"] };
	const pi = {
		on: (n, h) => handlers.set(n, h), registerCommand: (n, c) => commands.set(n, c), registerTool: () => {},
		getActiveTools: () => [...s.tools], setActiveTools: (t) => { s.tools = t; }, setModel: async () => true, setThinkingLevel: () => {},
		appendEntry: () => {}, getSessionName: () => "T",
	};
	registerAgents(pi, undefined, { hub: async () => { throw new Error("no hub"); }, on: () => false });
	const ctx = { model: undefined, modelRegistry: { getAll: () => [], find: () => undefined }, sessionManager: { getEntries: () => [] }, ui: { notify: (m, level) => notes.push({ m, level }) } };
	return { s, notes, command: (a) => commands.get("agent").handler(a, ctx), complete: (p) => commands.get("agent").getArgumentCompletions(p) };
}

test("/agent takes an external role by default (the default loader reads PI_CODING_AGENT_DIR); a broken file shows its error and `pi` still works", async () => {
	const dir = tmp();
	put(dir, "agents.config.ts", `export default { scribe: { tools: ["read"], prompt: "Write." } };`);
	await withAgentDir(dir, async () => {
		const p = fakePi();
		await p.command("scribe");
		assert.deepEqual(p.s.tools, ["read"]); assert.match(p.notes.at(-1).m, /now scribe/);
		await p.command("pi");
		put(dir, "agents.config.ts", `export default { scribe: { tols: [] } };`);
		await p.command("scribe");
		assert.equal(p.notes.at(-1).level, "error"); assert.match(p.notes.at(-1).m, /agents\.config\.ts.*unknown field "tols"/);
		assert.deepEqual(p.s.tools, ["read", "bash", "edit"], "role not applied");
		await p.command("pi");
		assert.equal(p.notes.at(-1).m, "agent: now pi", "plain pi is the way out of a broken config");
		assert.ok(p.notes.some(n => n.level === "error" && /agents\.config\.ts/.test(n.m) && n !== p.notes.at(-1)), "and the error is shown on the way");
		await p.command("");
		assert.equal(p.notes.at(-1).level, "error");
		assert.deepEqual(await p.complete(""), []);
	});
});

// ---------------------------------------------------------------------------------------------- the hub
const ctx = { publish() {}, notify() {}, liveSessions: () => [], queue: () => false, refreshSession() {} };
const sessions = { start: async () => {}, list: async () => new Set(), stop: async () => {} };

test("hub: external workflows are listed and start with an external role; malformed files show an error, never an empty list", async () => {
	const dir = tmp();
	put(dir, "agents.config.ts", `export default { scribe: { prompt: "Write." } };`);
	put(dir, "workflows.config.ts", WF);
	await withAgentDir(dir, async () => {
		const plugin = agentsHub({ enabled: () => true, sessions })(ctx);
		try {
			const list = await plugin.route("GET", "/api/agents/workflows", async () => ({}));
			assert.equal(list.status, 200);
			assert.ok(list.body.workflows.some(w => w.name === "quick" && w.description === "one step"));
			assert.deepEqual(list.body.workflows.map(w => w.name), ["quick"], "nothing packaged");
			const started = await plugin.route("POST", "/api/agents/runs", async () => ({ workflow: "quick", goal: "g" }));
			assert.equal(started.status, 200, JSON.stringify(started.body));

			put(dir, "workflows.config.ts", `export default { quick: { start: 1 } };`);
			utimesSync(join(dir, "workflows.config.ts"), new Date(), new Date(Date.now() + 9000));
			const bad = await plugin.route("GET", "/api/agents/workflows", async () => ({}));
			assert.equal(bad.status, 500); assert.match(bad.body.error, /workflows\.config\.ts.*workflow "quick": start must be a string/);
			assert.deepEqual(bad.body.workflows, []);
			const refused = await plugin.route("POST", "/api/agents/runs", async () => ({ workflow: "quick", goal: "g" }));
			assert.equal(refused.status, 400); assert.match(refused.body.error, /workflows\.config\.ts/);
		} finally { plugin.close(); }
	});
});
