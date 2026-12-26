// @area job/subagents @speed nightly @real (starts real children through pi-subagents)
// tools 2026-12-26: the refused login of flow-refused-login.test.mjs through the installed pi-subagents, whose check of the
// child's model must accept the move. The models are a local server that refuses every Codex request with a 401.
import "../helpers/real-temp.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
for (const key of Object.keys(process.env)) if (key.startsWith("PI_") || key === "PHI_AGENT") delete process.env[key];
const root = mkdtempSync(join(tmpdir(), "phi-refused-real-")), agent = join(root, "agent"), home = join(root, "phi");
Object.assign(process.env, { PI_SUBAGENTS_TEMP_ROOT: join(root, "subagents"), PI_CODING_AGENT_DIR: agent, PHI_HOME: home });
mkdirSync(join(agent, "agents"), { recursive: true }); mkdirSync(home);
const OPUS = "claude-opus-5-5", SOL = "gpt-6.2-sol", asked = [];
const server = createServer((req, res) => {
	let body = ""; req.on("data", c => { body += c; }); req.on("end", () => {
		const { model } = JSON.parse(body); asked.push(model);
		if (model === SOL) { res.writeHead(401, { "content-type": "application/json" }); return res.end('{"error":{"message":"Encountered invalidated oauth token for user, failing request"}}'); }
		res.writeHead(200, { "content-type": "text/event-stream" });
		const chunk = (delta, finish = null) => res.write(`data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", created: 0, model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
		chunk({ role: "assistant", content: "answer from Opus" }); chunk({}, "stop"); res.end("data: [DONE]\n\n");
	});
});
await new Promise(done => server.listen(0, "127.0.0.1", done));
const plugin = f => JSON.stringify(resolve("plugins", f));
// The providers of phi, which report a refused login to the route log, then Auto.
writeFileSync(join(agent, "ext.ts"), `
import { record } from ${plugin("account/route-log.ts")};
import chain from ${plugin("account/chain.ts")};
const model = (id: string) => ({ id, name: id, reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 200000, maxTokens: 1000 });
export default function (pi: any) {
	for (const [name, id] of [["phi-codex", "${SOL}"], ["phi-anthropic", "${OPUS}"]]) pi.registerProvider(name, { api: "openai-completions", baseUrl: "http://127.0.0.1:${server.address().port}/v1", apiKey: "test", models: [model(id)] });
	pi.on("message_end", (e: any) => { if (e.message.stopReason === "error" && e.message.provider === "phi-codex") record(process.env.PHI_HOME!, "phi-codex/${SOL}", "cx", { kind: "auth", scope: "account", reason: "unauthorized" }); });
	chain(pi);
}
`);
writeFileSync(join(agent, "settings.json"), JSON.stringify({ extensions: [join(agent, "ext.ts")], retry: { enabled: false } }));
for (const n of ["worker", "scout"]) writeFileSync(join(agent, "agents", `${n}.md`), readFileSync(new URL(`./fixtures/${n}.md`, import.meta.url)));
// The child has no Phi app, so the account plugin reads plain Pi's own account file.
mkdirSync(join(agent, "extensions/account"), { recursive: true });
writeFileSync(join(agent, "extensions/account/config.json"), JSON.stringify({ accounts: [{ id: "own", label: "own" }, { id: "cx", label: "cx", provider: "codex", dir: home }] }));
writeFileSync(join(home, "auth.json"), "{}");
writeFileSync(join(home, "models.yaml"), `plain:\n  - phi-anthropic/${OPUS}\nscout:\n  - phi-codex/${SOL}\n  - phi-anthropic/${OPUS}\n`);

const pi = await import("../../node_modules/@earendil-works/pi-coding-agent/dist/index.js");
const { loadExtensions } = await import("../../node_modules/@earendil-works/pi-coding-agent/dist/core/extensions/loader.js");
const { simplifySubagent } = await import("../../plugins/subagents/simple-subagent.ts");
const { withModelNote } = await import("../../plugins/subagents/model-note.ts");
const noop = () => {}, info = (provider, id) => ({ provider, id, name: id, api: "openai-completions", reasoning: false, input: ["text"], contextWindow: 200000, maxTokens: 1000, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } });
const all = [info("phi-auto", "auto"), info("phi-codex", SOL), info("phi-anthropic", OPUS)];
const models = { getAvailable: () => all, getAll: () => all, find: (p, id) => all.find(m => m.provider === p && m.id === id), getError: () => undefined, refresh: async () => {} };
const files = () => { try { return readdirSync(root, { recursive: true }).map(f => join(root, String(f))); } catch { return []; } };
const states = () => files().filter(f => f.endsWith("status.json")).flatMap(f => { try { return [JSON.parse(readFileSync(f, "utf8"))]; } catch { return []; } });
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
async function until(what, check, ms = 90_000) { for (const end = Date.now() + ms; ;) { const v = check(); if (v) return v; if (Date.now() > end) throw new Error(`timed out: ${what}; asked ${asked}; ${JSON.stringify(states()).slice(0, 1500)}`); await new Promise(r => setTimeout(r, 100)); } }
test.after(async () => { await until("runners ended", () => !states().some(s => alive(s.pid)), 20_000).catch(e => console.log(e.message)); server.close(); rmSync(root, { recursive: true, force: true, maxRetries: 5 }); });

/** The parent's notice about this run, from the files the child really wrote. */
function said(s) {
	process.env.PHI_SUBAGENT_RUNS_DIR = dirname(dirname(files().find(f => f.endsWith(`${s.runId}/status.json`))));
	return withModelNote({ customType: "subagent-notify", content: "Background task: **scout**\n\nresult", details: { runs: [{ runId: s.runId, agent: "scout" }] } }).details.modelNote ?? "";
}

async function start(task) {
	const loaded = await loadExtensions([resolve("node_modules/pi-subagents/index.js")], root, pi.createEventBus());
	assert.deepEqual(loaded.errors, []);
	const runner = new pi.ExtensionRunner(loaded.extensions, loaded.runtime, root, pi.SessionManager.inMemory(root), models);
	runner.bindCore({ sendMessage: noop, sendUserMessage: noop, appendEntry: noop, setSessionName: noop, getSessionName: () => undefined, setLabel: noop, getActiveTools: () => [], getAllTools: () => [], getSettings: () => ({}), setActiveTools: noop, refreshTools: noop, getCommands: () => [], setModel: async () => true, getThinkingLevel: () => "off", setThinkingLevel: noop },
		{ getModel: () => all[2], getScopedModels: () => [], isIdle: () => true, isProjectTrusted: () => true, getSignal: () => undefined, abort: noop, hasPendingMessages: () => false, shutdown: noop, getContextUsage: () => undefined, compact: noop, getSystemPrompt: () => "", getSystemPromptOptions: () => ({}) }, { registerProvider: noop, unregisterProvider: noop });
	await runner.emit({ type: "session_start", reason: "startup" });
	const tool = simplifySubagent(loaded.extensions[0].tools.get("subagent").definition, () => "off", m => m);
	const seen = new Set(states().map(s => s.runId)); asked.length = 0;
	const out = await tool.execute("c", { action: "start", tasks: [{ agent: "scout", task: "look", ...task }] }, new AbortController().signal, noop, runner.createContext());
	assert.notEqual(out.isError, true, JSON.stringify(out.content));
	return until("child ended", () => states().find(s => !seen.has(s.runId) && !["running", "queued"].includes(s.state)));
}

test("a real child whose login is refused ends complete on its role's next model", { timeout: 120_000 }, async () => {
	const s = await start({});
	assert.deepEqual([...asked], [SOL, OPUS], JSON.stringify(s).slice(0, 1500)); assert.equal(s.state, "complete", JSON.stringify(s).slice(0, 1500));
	assert.match(said(s), /^Model: auto: opus 5\.5; moved from gpt-6\.2-sol to claude-opus-5-5: login refused \(cx\)$/);
});

test("a real child given the refused model fails on it", { timeout: 120_000 }, async () => {
	const s = await start({ model: `phi-codex/${SOL}` });
	assert.deepEqual([...new Set(asked)], [SOL]); assert.equal(s.state, "failed");
	assert.match(said(s), /^Model: gpt-6\.2-sol: login refused \(cx\)$/);
});
