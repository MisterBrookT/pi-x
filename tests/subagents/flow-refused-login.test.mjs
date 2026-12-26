// @area job/subagents @speed pr
// @passes-on-base reads the provider names from provider-ids.ts, so it passes under the old and the new names
// tools 2026-12-26: a login died between a child's start and its first call ("Encountered invalidated oauth token"), and
// three scouts ended there although their role had a second model. A child without a model of its own runs on Auto over its
// role's list, so a refused login moves it on; a child given a model keeps that model.
import "../account/phi-host.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PROVIDERS } from "../../plugins/shared/provider-ids.ts";
const CLAUDE = PROVIDERS.anthropic.current, AUTO_ID = PROVIDERS.auto.current;
delete process.env.PHI_AGENT;
const home = process.env.PHI_HOME = mkdtempSync(join(tmpdir(), "phi-refused-login-"));
process.env.PI_CODING_AGENT_DIR = mkdtempSync(join(tmpdir(), "phi-refused-agent-"));
writeFileSync(join(home, "config.json"), JSON.stringify({ accounts: [{ id: "own", label: "own" }, { id: "cx", label: "cx", provider: "codex", dir: home }] }));
writeFileSync(join(home, "auth.json"), "{}");
const OPUS = "claude-opus-5-5", SOL = "gpt-6.2-sol", AUTO = { provider: AUTO_ID, id: "auto" };
writeFileSync(join(home, "models.yaml"), `plain:\n  - ${CLAUDE}/${OPUS}\nscout:\n  - phi-codex/${SOL}:high\n  - ${CLAUDE}/${OPUS}:high\n`);
const { piSession, say } = await import("../helpers/pi-session.mjs");
const { record } = await import("../../plugins/account/route-log.ts");
const { logClear } = await import("../../plugins/shared/phidb.ts");
const { default: chain } = await import("../../plugins/account/chain.ts");
const { subagentRequest } = await import("../../plugins/subagents/simple-subagent.ts");

const model = id => ({ id, name: id, reasoning: true, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 200000, maxTokens: 1000 });
const providers = pi => {
	pi.registerProvider(CLAUDE, { api: "openai-completions", baseUrl: "https://example.invalid", apiKey: "test", models: [model(OPUS)] });
	pi.registerProvider("phi-codex", { api: "openai-completions", baseUrl: "https://example.invalid", apiKey: "test", models: [model(SOL)] });
};
const opus = { provider: CLAUDE, id: OPUS }, parent = { model: opus, thinking: "high", available: [AUTO, opus, { provider: "phi-codex", id: SOL }] };
const launch = (task = {}, p = parent) => subagentRequest({ action: "start", tasks: [{ agent: "scout", task: "look", ...task }] }, p);

/** What pi-subagents gives a child: PI_SUBAGENT_CHILD, the launch's bindings as canonical JSON, and the launch model. */
async function child(t, request, refuse, more = []) {
	logClear("route-event", home);
	const old = [process.env.PI_SUBAGENT_CHILD, process.env.PI_SUBAGENT_EXTENSION_BINDINGS];
	process.env.PI_SUBAGENT_CHILD = "1";
	if (request.options?.extensionBindings) process.env.PI_SUBAGENT_EXTENSION_BINDINGS = JSON.stringify(request.options.extensionBindings);
	t.after(() => { for (const [i, k] of ["PI_SUBAGENT_CHILD", "PI_SUBAGENT_EXTENSION_BINDINGS"].entries()) if (old[i] === undefined) delete process.env[k]; else process.env[k] = old[i]; });
	const asked = [];
	const h = await piSession(t, ({ model: m, index }) => { asked.push(`${m.provider}/${m.id}`); return refuse(m, index) ?? say("done"); }, { extensions: [providers, chain, ...more] });
	const [provider, rest] = request.model.split("/"), id = rest.split(":")[0];
	await h.session.setModel(h.session.modelRuntime.getModel(provider, id));
	await h.session.prompt("look"); await h.session.agent.waitForIdle();
	return { asked, h };
}
const notes = h => h.sm.getBranch().filter(e => e.type === "custom" && e.customType === "phi-model-note").map(e => e.data.text);
const solRefused = m => { if (m.provider !== "phi-codex") return;
	record(home, `phi-codex/${SOL}`, "cx", { kind: "auth", scope: "account", reason: "unauthorized" });
	throw new Error("Encountered invalidated oauth token for user, failing request"); };

test("a login refused at the first call: the child moves to its role's next model and answers", { timeout: 30000 }, async t => {
	const { asked, h } = await child(t, launch(), solRefused);
	assert.deepEqual(asked, [`phi-codex/${SOL}`, `${CLAUDE}/${OPUS}`]);
	assert.equal(h.session.messages.at(-1).stopReason, "stop");
	assert.equal(`${h.session.model.provider}/${h.session.model.id}`, `${AUTO_ID}/auto`, "the child's own model never changes, which pi-subagents would fail");
	assert.deepEqual(notes(h), ["moved from gpt-6.2-sol to claude-opus-5-5: login refused (cx)"]);
});

test("a child given a model keeps it: the refused login ends it, no other model is asked", { timeout: 30000 }, async t => {
	const request = launch({ model: `phi-codex/${SOL}` });
	assert.match(request.model, new RegExp(`^phi-codex/${SOL}`));
	const { asked, h } = await child(t, request, solRefused);
	assert.deepEqual(asked, [`phi-codex/${SOL}`]); assert.equal(h.session.messages.at(-1).stopReason, "error");
	assert.deepEqual(notes(h), ["gpt-6.2-sol: login refused (cx)"]);
});

test("a child under the provider's other name says why its model is out", { timeout: 30000 }, async t => {
	const other = pi => pi.registerProvider("pi-codex", { api: "openai-completions", baseUrl: "https://example.invalid", apiKey: "test", models: [model(SOL)] });
	const { h } = await child(t, { model: `pi-codex/${SOL}` }, () => {
		record(home, `pi-codex/${SOL}`, "cx", { kind: "limit", scope: "model", reset: Date.now() + 3600_000 });
		throw new Error("usage limit reached");
	}, [other]);
	assert.deepEqual(notes(h), ["gpt-6.2-sol: limit reached (cx)"]);
});

test("a forked child follows its own role, not the role entry copied from its parent", { timeout: 30000 }, async t => {
	const copied = pi => pi.on("session_start", () => pi.appendEntry("phi-agent", { role: "plain" }));
	const { asked } = await child(t, launch(), () => {}, [copied]);
	assert.deepEqual(asked, [`phi-codex/${SOL}`], "scout starts on Sol; plain would start on Opus");
});

test("several children: each gets its own role; without Auto in the session the pick is used as before", () => {
	const two = subagentRequest({ action: "start", tasks: [{ agent: "scout", task: "a" }, { agent: "scout", task: "b", model: OPUS }] }, parent).options.script;
	const [a, b] = JSON.parse(/runs\.all\((.*)\);/.exec(two)[1]);
	assert.match(a.model, new RegExp(`^${AUTO_ID}/auto:`)); assert.deepEqual(a.extensionBindings, { "phi.role/1": { role: "scout" } });
	assert.match(b.model, new RegExp(OPUS)); assert.equal(b.extensionBindings, undefined);
	const plain = launch({}, { ...parent, available: parent.available.slice(1) });
	assert.equal(plain.model, `phi-codex/${SOL}:high`); assert.equal(plain.options, undefined);
});

test("a login refused in the middle of a task: the finished tool call is kept and never runs again", { timeout: 30000 }, async t => {
	const mark = join(home, "ran.txt");
	const { asked, h } = await child(t, launch(), (m, index) => index === 0
		? { content: [{ type: "toolCall", id: "t1", name: "bash", arguments: { command: `echo ran >> ${mark}; echo saved-result` } }] } : solRefused(m));
	assert.deepEqual(asked, [`phi-codex/${SOL}`, `phi-codex/${SOL}`, `${CLAUDE}/${OPUS}`]);
	assert.equal(readFileSync(mark, "utf8"), "ran\n");
	const last = h.requests.at(-1).messages.filter(m => m.role === "toolResult");
	assert.equal(last.length, 1); assert.match(JSON.stringify(last[0]), /saved-result/, "the next model gets the result");
	assert.equal(h.session.messages.at(-1).stopReason, "stop");
});

test("a child whose first model works again says that it moved back", { timeout: 30000 }, async t => {
	let refused = false;
	const { asked, h } = await child(t, launch(), (m, index) => {
		if (!refused) { refused = true; return solRefused(m); }
		logClear("route-event", home); // the login works again
		return index === 1 ? { content: [{ type: "toolCall", id: "t1", name: "bash", arguments: { command: "echo x" } }] } : undefined;
	});
	assert.deepEqual(asked, [`phi-codex/${SOL}`, `${CLAUDE}/${OPUS}`, `phi-codex/${SOL}`]);
	assert.deepEqual(notes(h), ["moved from gpt-6.2-sol to claude-opus-5-5: login refused (cx)", "moved from claude-opus-5-5 to gpt-6.2-sol: gpt-6.2-sol works again"]);
});
