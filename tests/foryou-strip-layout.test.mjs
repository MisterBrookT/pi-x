// brook 11-05 (Mac TUI strip): "+N older" sits on the last card row, not its own line; the rules above and below the
// strip span the full pane width like the input box line; a rule separates the strip from the todo list.
import assert from "node:assert/strict";
import test from "node:test";
import { forYouLines, stripRule } from "../plugins/foryou/for-you-list.ts";

const now = Date.parse("2026-11-05T12:00:00Z");
const r = (id, h) => ({ id, kind: "card", who: "W" + id, gist: "G" + id, full: "", source: "s", at: now - h * 3600e3, urgent: false });
const plain = (s) => s.replace(/\x1b\[[0-9;]*m/g, "");

test("'+N older' goes at the end of the last card row, not its own line", () => {
	assert.deepEqual(forYouLines([r("a", 1), r("b", 30)], undefined, false, false, now), ["Wa  Ga   +1 older"]);
	assert.deepEqual(forYouLines([r("a", 1), r("b", 2), r("c", 3), r("d", 4), r("e", 30)], undefined, false, false, now), ["Wa  Ga", "Wb  Gb", "Wc  Gc   +1 more, 1 older"]);
	assert.deepEqual(forYouLines([r("b", 30), r("c", 80)], undefined, false, false, now), ["+2 older"], "no recent rows: the count alone");
});

test("strip rules span the full width given (like the input box line)", () => {
	for (const w of [60, 120, 200]) assert.equal([...plain(stripRule(w))].length, w);
});

test("the todo list starts with its own full-width rule (divider between the For you strip and the todo)", async () => {
	const { default: todo } = await import("../plugins/todo/index.ts");
	const handlers = new Map(); let factory;
	const pi = { on: (n, f) => handlers.set(n, f), events: { on() {}, emit() {} }, registerTool(t) { this.tool = t; }, registerCommand() {}, registerShortcut() {}, registerFlag() {}, getFlag() {}, sendMessage() {}, appendEntry() {} };
	todo(pi);
	const ctx = { hasUI: true, ui: { setWidget: (k, f) => { if (k === "pix-todo") factory = f; }, setStatus() {}, notify() {} }, sessionManager: { getBranch: () => [], getEntries: () => [], buildContextEntries: () => [] } };
	await handlers.get("session_start")?.({}, ctx);
	await pi.tool.execute("t", { action: "add", text: "Step one" }, undefined, undefined, ctx);
	const lines = factory({ requestRender() {} }, { fg: (_c, t) => t }).render(100).map(plain);
	assert.equal(lines[0], "─".repeat(100));
	assert.match(lines[1], /Step one/);
});
