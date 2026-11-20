// @area background/subagents @speed fast
// brook 11-10 ("cool. do it"), on ~/Desktop/pix-prompt-audit.md items 1-6: trim the tool schemas and prompt text
// every session carries. No bg_wait tool (the tracker wakes on end), no todo alias, no "ignored" fields in chat and
// background (old calls with them still validate). Items 5-6 (question, addendum) wait for brook's review.
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";
import { validateToolArguments } from "@earendil-works/pi-ai";
process.env.PIX_HOME ??= mkdtempSync(join(tmpdir(), "trim-home-"));
process.env.PI_CODING_AGENT_DIR ??= mkdtempSync(join(tmpdir(), "trim-agent-"));
const jiti = createJiti(import.meta.url);

function collect(register) {
	const tools = {};
	const pi = new Proxy({}, { get: (_t, k) => k === "registerTool" ? (x) => { tools[x.name] = x; } : k === "events" ? { on() {}, emit() {} }
		: k === "getActiveTools" ? () => [] : k === "getSessionName" ? () => "t" : () => {} });
	register(pi);
	return tools;
}
const props = (tool) => Object.keys(tool.parameters.properties);

test("chat schema has no ignored fields, and an old call carrying them still validates", async () => {
	const { default: reg } = await jiti.import("../../plugins/chat/index.ts", {});
	const chat = collect(reg).chat;
	for (const f of ["check", "claims", "grant", "keep", "kind", "label", "thread", "wait"]) assert.ok(!props(chat).includes(f), f);
	assert.doesNotMatch(JSON.stringify(chat.parameters), /ignored/i);
	const args = { action: "send", to: "pix", message: "hi", thread: "x", wait: true, kind: "ask", label: "l", keep: true, check: "c", grant: ["a"], claims: ["b"] };
	assert.equal(validateToolArguments(chat, { name: "chat", arguments: args }).message, "hi");
});

test("background schema has no reminder/intervalSeconds, and an old call carrying them still validates", async () => {
	const { default: reg } = await jiti.import("../../plugins/background/index.ts", {});
	const bg = collect(reg).background;
	for (const f of ["reminder", "intervalSeconds"]) assert.ok(!props(bg).includes(f), f);
	const args = { action: "start", command: "true", reminder: "off", intervalSeconds: 60 };
	assert.equal(validateToolArguments(bg, { name: "background", arguments: args }).command, "true");
});

test("no hidden todo alias; update_plan stays", async () => {
	const { default: reg } = await jiti.import("../../plugins/todo/index.ts", {});
	const tools = collect(reg);
	assert.ok(!("todo" in tools));
	assert.ok("update_plan" in tools);
});

test("child runtime registers no bg_wait tool", async () => {
	const { default: reg } = await jiti.import("../../node_modules/pi-subagents/src/runs/shared/subagent-prompt-runtime.js", {});
	const names = [];
	const pi = new Proxy({}, { get: (_t, k) => k === "registerTool" ? (x) => names.push(x.name) : k === "events" ? { on() {}, emit() {} } : () => {} });
	reg(pi);
	assert.ok(!names.includes("bg_wait"), names.join(","));
});
