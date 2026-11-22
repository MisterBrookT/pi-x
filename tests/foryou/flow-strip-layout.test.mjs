// @area 4u @speed fast
// brook 11-05 (Mac TUI strip): "+N older" sits on the last card row, not its own line; the rules above and below the
// strip span the full pane width like the input box line; a rule separates the strip from the todo list.
import assert from "node:assert/strict";
import test from "node:test";
import { forYouLines, stripRule } from "../../plugins/foryou/for-you-list.ts";
// brook 2026-11-22 (/strip): these rules describe the full strip; lean (the default) folds it to one line each.
{ const { createJiti: cj } = await import("jiti"); (await cj(import.meta.url).import("../../plugins/core/strip-registry.ts")).applyStripPreset("full", false); }

const now = Date.parse("2026-11-05T12:00:00Z");
const r = (id, h) => ({ id, kind: "card", who: "W" + id, gist: "G" + id, full: "", source: "s", at: now - h * 3600e3, urgent: false });
const plain = (s) => s.replace(/\x1b\[[0-9;]*m/g, "");

test("every waiting card is its own row, no '+N older' counter (brook 11-08)", () => {
	assert.deepEqual(forYouLines([r("a", 1), r("b", 30)], undefined, false, false, now), ["Wa  Ga", "Wb  Gb"]);
	assert.deepEqual(forYouLines([r("b", 30), r("c", 80)], undefined, false, false, now), ["Wb  Gb", "Wc  Gc"]);
	const ten = [..."abcdefghij"].map((k, i) => r(k, i + 1));
	const v = forYouLines(ten, undefined, false, false, now);
	assert.equal(v.length, 3, "stripMax caps it (default 3, brook 11-12)");
	assert.match(v[2], /   \+7 more$/);
});

test("strip rules span the full width given (like the input box line)", () => {
	for (const w of [60, 120, 200]) assert.equal([...plain(stripRule(w))].length, w);
});

test("the todo list starts with its own full-width rule (divider between the 4u strip and the todo)", async () => {
	const { default: todo } = await import("../../plugins/todo/index.ts");
	const handlers = new Map(); let factory;
	const pi = { on: (n, f) => handlers.set(n, f), events: { on() {}, emit() {} }, registerTool(t) { this.tool = t; }, registerCommand() {}, registerShortcut() {}, registerFlag() {}, getFlag() {}, sendMessage() {}, appendEntry() {} };
	todo(pi);
	const ctx = { hasUI: true, ui: { setWidget: (k, f) => { if (k === "pix-todo") factory = f; }, setStatus() {}, notify() {} }, sessionManager: { getBranch: () => [], getEntries: () => [], buildContextEntries: () => [] } };
	await handlers.get("session_start")?.({}, ctx);
	await pi.tool.execute("t", { plan: [{ step: "Step one", status: "pending" }] }, undefined, undefined, ctx);
	const lines = factory({ requestRender() {} }, { fg: (_c, t) => t }).render(100).map(plain);
	assert.equal(lines[0], "─".repeat(100));
	assert.match(lines[1], /Step one/);
});
