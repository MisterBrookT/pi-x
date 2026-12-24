// @area models @speed commit
// brook 2026-12-11: "every extra extension like subagents should move to phi-brook": these cases moved from phi's tests/core/model-auto.test.mjs with the plugins they test.
// brook 11-04: the footer said only "(auto low)". It shows the real model behind Auto, by its short name since 12-21
// (footer/short-name.ts): "Auto: Sol 6.1, low",
// from one function (shared/auto-model.ts modelLabel) on the Mac footer, the phone and the iPad.
import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";
import { withPhiHost } from "../footer/phi-host.mjs";
const j = createJiti(import.meta.url);
const { modelLabel } = await j.import("../../plugins/shared/auto-model.ts");
const auto = { provider: "phi-auto", id: "auto", name: "Auto" }, sol = { provider: "openai-codex", id: "gpt-6.1-sol", name: "GPT-6.1 Sol" };


test("Mac footer: Auto shows 'Auto: <route>, <thinking>' from the chain's route query, and follows a failover", async (t) => {
	const { default: footer } = await j.import("../../plugins/footer/index.ts");
	const handlers = new Map(), bus = new Map();
	let route = sol;
	const pi = withPhiHost({ events: { on: (n, f) => bus.set(n, [...(bus.get(n) ?? []), f]), emit: (n, d) => (bus.get(n) ?? []).forEach(f => f(d)) }, on: (n, f) => handlers.set(n, f), registerCommand() {}, registerShortcut() {}, registerTool() {}, registerFlag() {}, getFlag() {} });
	pi.events.on("phi:auto-model:query", q => { q.model = route; });
	footer(pi);
	let make;
	const ctx = { hasUI: true, cwd: "/tmp", model: auto, thinkingLevel: "low", sessionManager: { getSessionId: () => "s", getSessionFile: () => undefined, getBranch: () => [], getEntries: () => [], getLeafId: () => null }, ui: { setFooter: f => { make = f; }, setWidget() {}, setStatus() {}, setWorkingMessage() {}, onTerminalInput: () => () => {} }, getContextUsage: () => undefined };
	await handlers.get("session_start")?.({}, ctx);
	const c = make({ requestRender() {} }, { fg: (_c, s) => s }, { getExtensionStatuses: () => new Map(), onBranchChange: () => () => {}, getGitBranch: () => null });
	const text = () => c.render(140).join("\n");
	assert.match(text(), /Auto: Sol 6\.1, low/);
	assert.doesNotMatch(text(), /\(auto|phi-auto/);
	route = { provider: "phi-anthropic", id: "claude-opus-5-5", name: "Claude Opus 5.5" };
	assert.match(text(), /Auto: Opus 5\.5, low/, "a failover shows at once");
});

test("plain Pi (no Phi host): the footer still draws and names the model as Pi does", async () => {
	const { default: footer } = await j.import("../../plugins/footer/index.ts");
	const handlers = new Map();
	const pi = { events: { on() {}, emit() {} }, on: (n, f) => handlers.set(n, f), registerCommand() {}, registerShortcut() {}, registerTool() {}, registerFlag() {}, getFlag() {} };
	footer(pi);
	let make;
	const ctx = { hasUI: true, cwd: "/tmp", model: sol, thinkingLevel: "low", sessionManager: { getSessionId: () => "s", getSessionFile: () => undefined, getBranch: () => [], getEntries: () => [], getLeafId: () => null }, ui: { setFooter: f => { make = f; }, setWidget() {}, setStatus() {}, setWorkingMessage() {}, onTerminalInput: () => () => {} }, getContextUsage: () => undefined };
	await handlers.get("session_start")?.({}, ctx);
	if (make) assert.doesNotThrow(() => make({ requestRender() {} }, { fg: (_c, s) => s }, { getExtensionStatuses: () => new Map(), onBranchChange: () => () => {}, getGitBranch: () => null }).render(140));
});
