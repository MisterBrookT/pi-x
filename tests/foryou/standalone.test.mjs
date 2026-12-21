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
import { host } from "../../plugins/foryou/host.ts";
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

function fake(withHost) {
	const handlers = new Map(), events = createEventBus(), widgets = {}, sent = [], renderers = {};
	let tool;
	if (withHost) events.on("phi:host:foryou", part => Object.assign(part, host({ events })));
	const pi = { events, on: (n, h) => handlers.set(n, [...(handlers.get(n) ?? []), h]), registerTool: v => { tool = v; }, registerShortcut() {}, registerCommand() {},
		registerMessageRenderer: (k, r) => { renderers[k] = r; }, getActiveTools: () => [], setActiveTools() {}, getSessionName: () => "learn",
		sendMessage: (m, o) => sent.push([m, o]) };
	return { pi, handlers, widgets, sent, renderers, tool: () => tool,
		fire: async (n, e, ctx) => { let r; for (const h of handlers.get(n) ?? []) { r = await h(e, ctx) ?? r; if (r?.action === "handled") break; } return r; } };
}

test("no host: the tool adds, lists, updates and removes; the strip draws through Pi's widget; loop prompts pass through unfolded", async t => {
	const dir = await mkdtemp(join(tmpdir(), "4u-plain-"));
	t.after(() => rm(dir, { recursive: true, force: true }));
	const h = fake(false);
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

test("with the host: a Phi loop prompt folds into one phi-loop message", async t => {
	const dir = await mkdtemp(join(tmpdir(), "4u-host-"));
	t.after(() => rm(dir, { recursive: true, force: true }));
	const h = fake(true);
	register(h.pi, { dir, cardPollMs: 60_000 });
	const text = "A proactive loop from x:\n\n**Pick the venue**\nWhy: y\n\nWhen you stop, record where the loop stands";
	const r = await h.fire("input", { source: "extension", text }, { isIdle: () => true });
	assert.equal(r.action, "handled");
	assert.equal(h.sent[0][0].customType, "phi-loop");
	assert.equal(h.sent[0][0].details.title, "Pick the venue");
});

test("promptOrigin trusts the same typed prompts as the account trigger classifier", () => {
	for (const [prompt, source] of [["hello", "interactive"], ["hello", "rpc"], ["hello", "extension"], ["[4u: new messages x]", "interactive"], ["[do] live ask x", "rpc"], ["  [4u: held]", "interactive"], ["hello", undefined]]) {
		const handlers = new Map(), events = createEventBus();
		const origin = promptOrigin({ events, on: (n, f) => handlers.set(n, f) });
		origin.input({ text: prompt, source }, prompt, true);
		handlers.get("before_agent_start")({ messageType: "user", prompt });
		assert.equal(origin.direct(), classify({ messageType: "user", prompt, source }) === "user", `${source}: ${prompt}`);
	}
});
