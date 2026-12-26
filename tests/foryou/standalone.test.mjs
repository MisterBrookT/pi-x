// @area 4u @speed commit
// brook 2026-12-22 (task standalone-sessions): "decouple session tools from app using native Pi and optional lazy host via
// shared/host-services.ts; no silently dropped features." 4u's list, its tool, the strip above the input and its keys are
// plain Pi; the phone page, the phone's strip text, the event log mirror and the folded loop prompts are the Phi app's.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createEventBus } from "@earendil-works/pi-coding-agent";
import register from "../../plugins/foryou/index.ts";
import { promptOrigin } from "../../plugins/foryou/prompt-origin.ts";
import { classify } from "../../plugins/account/usage.ts";

const root = fileURLToPath(new URL("../..", import.meta.url));
const sdk = process.env.PI_TEST_SDK ?? "@earendil-works/pi-coding-agent";
delete process.env.PI_SUBAGENT_CHILD; delete process.env.PI_SUBAGENT_DEPTH;

test("Pi loads foryou without the Phi app", async t => {
	const { DefaultResourceLoader, SettingsManager } = await import(sdk);
	const agentDir = await mkdtemp(join(tmpdir(), "pi-foryou-"));
	t.after(() => rm(agentDir, { recursive: true, force: true }));
	const loader = new DefaultResourceLoader({ cwd: agentDir, agentDir, settingsManager: SettingsManager.inMemory(), noExtensions: true,
		additionalExtensionPaths: [join(root, "plugins/foryou/index.ts")] });
	await loader.reload();
	assert.deepEqual(loader.getExtensions().errors, []);
	const [ext] = loader.getExtensions().extensions;
	assert.ok(ext.tools.has("foryou"));
});

function fake() {
	const handlers = new Map(), events = createEventBus(), widgets = {}, sent = [], renderers = {};
	let tool;
	const pi = { events, on: (n, h) => handlers.set(n, [...(handlers.get(n) ?? []), h]), registerTool: v => { tool = v; }, registerShortcut() {}, registerCommand() {},
		registerMessageRenderer: (k, r) => { renderers[k] = r; }, getActiveTools: () => [], setActiveTools() {}, getSessionName: () => "learn",
		sendMessage: (m, o) => sent.push([m, o]) };
	return { pi, handlers, widgets, sent, renderers, tool: () => tool,
		fire: async (n, e, ctx) => { let r; for (const h of handlers.get(n) ?? []) { r = await h(e, ctx) ?? r; if (r?.action === "handled") break; } return r; } };
}

test("no host: the tool adds, lists, updates and removes; the strip draws through Pi's widget; loop prompts pass through unfolded", async t => {
	const dir = await mkdtemp(join(tmpdir(), "4u-plain-"));
	t.after(() => rm(dir, { recursive: true, force: true }));
	const h = fake();
	register(h.pi, { dir, cardPollMs: 60_000 });
	const ctx = { mode: "tui", hasUI: true, isIdle: () => true, cwd: "/x", sessionManager: { getSessionId: () => "s1", getSessionName: () => "learn" },
		ui: { setWidget: (k, v) => { h.widgets[k] = v; }, getEditorText: () => "", setEditorText() {}, notify() {}, onTerminalInput: () => () => {} } };
	const run = async p => (await h.tool().execute("id", p, undefined, undefined, ctx)).content[0].text;
	await h.fire("session_start", {}, ctx);
	await h.fire("input", { source: "interactive", text: "add one" }, ctx);
	await h.fire("before_agent_start", { messageType: "user", prompt: "add one" }, ctx);
	const added = await run({ action: "add", text: "Ming wants the eval numbers", source: "feishu" });
	const id = /Added (\w+)/.exec(added)?.[1];
	assert.ok(id, added);
	assert.match(await run({ action: "list" }), /Ming wants the eval numbers/);
	assert.match(await run({ action: "update", id, text: "Ming wants the eval table" }), /Updated/);
	await h.fire("agent_end", {}, ctx);
	assert.match(await run({ action: "remove", id, why: "done" }), /Removed/);
	assert.equal(await run({ action: "list" }), "(empty)");
	// Phi's own loop prompt is plain text here: nothing folds it, nothing swallows it.
	const loop = "brook tapped \"Draft\" on loop a.\n\n(x)";
	assert.deepEqual(await h.fire("input", { source: "extension", text: loop }, ctx), { action: "continue" });
	assert.deepEqual(h.sent, []);
});

test("promptOrigin trusts the same typed prompts as the account trigger classifier", () => {
	for (const [prompt, source] of [["hello", "interactive"], ["hello", "rpc"], ["hello", "extension"], ["[4u: new messages x]", "interactive"], ["[do] live ask x", "rpc"], ["  [4u: held]", "interactive"], ["hello", undefined]]) {
		const handlers = new Map(), events = createEventBus();
		const origin = promptOrigin({ events, on: (n, f) => handlers.set(n, f) });
		origin.input({ text: prompt, source }, true);
		handlers.get("before_agent_start")({ messageType: "user", prompt });
		assert.equal(origin.direct(), classify({ messageType: "user", prompt, source }) === "user", `${source}: ${prompt}`);
	}
});

// brook 2026-12-26: delete @foryou mentions. What he types reaches the model as typed, and the input box adds no 4u items to "@".
test("@foryou:<id> is plain text and the input box gets no 4u completion", async () => {
	const handlers = {}, added = [], on = (n, f) => (handlers[n] ??= []).push(f);
	const pi = new Proxy({ on, events: { on() {}, emit() {} } }, { get: (t, k) => t[k] ?? (() => {}) });
	register(pi, { dir: await mkdtemp(join(tmpdir(), "no-mention-")), sessions: async () => [] });
	const ui = new Proxy({ addAutocompleteProvider: f => added.push(f) }, { get: (t, k) => t[k] ?? (() => {}) });
	const ctx = { mode: "tui", ui, cwd: tmpdir(), isIdle: () => true, sessionManager: { getSessionId: () => "s", getEntries: () => [], getBranch: () => [] } };
	try {
		for (const h of handlers.session_start) await h({}, ctx);
		assert.equal(added.length, 0);
		for (const h of handlers.input) assert.equal((await h({ type: "input", text: "see @foryou:251a4abe", source: "interactive" }, ctx)).action, "continue");
	} finally { for (const h of handlers.session_shutdown ?? []) await h({}, ctx); }
});
