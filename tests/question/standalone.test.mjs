// @area ui-mac @speed commit
// brook 2026-12-22 (task standalone-ui): "decouple UI plugins from Phi for Pi standalone. Use Pi native behavior and
// optional lazy host via shared/host-services.ts; no dropped features." The question tool loads in plain Pi and follows
// the same presence rule as under Phi (2026-12-25, milestone 5: features work with only Pi); Stop closes the open picker.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createEventBus } from "@earendil-works/pi-coding-agent";
import register from "../../plugins/question/index.ts";
import { markBrookMessage } from "../../plugins/shared/presence.ts";

const root = fileURLToPath(new URL("../..", import.meta.url));
const sdk = process.env.PI_TEST_SDK ?? "@earendil-works/pi-coding-agent";
const plain = { fg: (_c, t) => t, bold: t => t };

test("Pi loads question without the Phi app", async t => {
	const { DefaultResourceLoader, SettingsManager } = await import(sdk);
	const agentDir = await mkdtemp(join(tmpdir(), "pi-question-"));
	t.after(() => rm(agentDir, { recursive: true, force: true }));
	const loader = new DefaultResourceLoader({ cwd: agentDir, agentDir, settingsManager: SettingsManager.inMemory(), noExtensions: true,
		additionalExtensionPaths: [join(root, "plugins/question/index.ts")] });
	await loader.reload();
	assert.deepEqual(loader.getExtensions().errors, []);
	assert.ok([...loader.getExtensions().extensions[0].tools.keys()].includes("question"));
});

const setup = () => {
	let tool; const events = createEventBus(), handlers = {};
	register({ registerTool: t => { tool = t; }, events, on: (n, f) => { handlers[n] = f; } });
	return { tool, events, type: () => handlers.input({ text: "hi", source: "interactive" }) };
};

test("no host: a question waits for the click when brook just typed, and the call line is Pi's own", async () => {
	const { tool, type } = setup();
	type();
	assert.match(tool.renderCall({ question: "Ship now?" }, plain).render(80).join(""), /^question Ship now\?\s*$/);
	let picked;
	const ctx = { mode: "tui", ui: { notify() {}, custom: f => new Promise(res => { picked = f({ requestRender() {} }, plain, {}, res); queueMicrotask(() => { picked.handleInput("2"); picked.handleInput("\r"); }); }) } };
	const r = await tool.execute("q1", { question: "Ship now?", options: [{ label: "Ship" }, { label: "Wait" }] }, undefined, undefined, ctx);
	assert.equal(r.details.offline, undefined);
	assert.match(r.content[0].text, /User selected: 2\. Wait/);
});

test("no host: Stop closes the open picker like Esc, one question and several", async () => {
	for (const input of [{ question: "One?", options: [{ label: "a" }] }, { questions: [{ header: "A", question: "?", options: [{ label: "a" }] }, { header: "B", question: "?", options: [{ label: "b" }] }] }]) {
		const { tool, type } = setup();
		type();
		const stop = new AbortController();
		const ctx = { mode: "tui", ui: { notify() {}, custom: f => new Promise(res => { f({ requestRender() {} }, plain, {}, res); setTimeout(() => stop.abort(), 5); }) } };
		const r = await tool.execute("s1", input, stop.signal, undefined, ctx);
		assert.match(r.content[0].text, /cancelled/i);
	}
});

test("no host: 30 min after brook's last message the first option is taken, and the answer says so", async () => {
	const { tool } = setup();
	markBrookMessage(Date.now() - 31 * 60_000);
	const ctx = { mode: "tui", ui: { notify() {}, custom: () => { throw new Error("no picker offline"); } } };
	const r = await tool.execute("a1", { question: "Ship now?", options: [{ label: "Ship" }, { label: "Wait" }] }, undefined, undefined, ctx);
	assert.equal(r.details.offline, true);
	assert.match(r.content[0].text, /brook is offline.*picked "Ship"/);
});
