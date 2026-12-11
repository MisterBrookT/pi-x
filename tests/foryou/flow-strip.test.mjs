// @area 4u @speed pr
// @passes-on-base setup only: an unused empty inbox.jsonl is no longer written (old-file migration deleted)
// 4u strip model, no browser (brook 11-27, test audit step 5: seven strip files merged into this one and
// flow-strip-browser.test.mjs; every rule comment kept).
// from flow-strip-layout:
// brook 11-05 (Mac TUI strip): "+N older" sits on the last card row, not its own line; the rules above and below the
// strip span the full pane width like the input box line; a rule separates the strip from the todo list.
// from flow-one-strip:
// brook 11-10 ("#1 yes", Phi low-risk cuts): one 4u data path. During the 5 s drop/undo window the Mac hid dropped rows
// but the phone still showed them. brook 11-20: the undo window (pending-drop.json) is gone; both read the same list.
// from flow-flat-strip:
// brook 11-10: "one flat list; each row is text plus x. Tap/Enter puts the text in the input. x removes the row.
// No buttons, statuses, line groups or avatars. Mac and phone render the same screen-state model."
// The Mac strip lines and the phone rows (390 and 1180 wide) come from one forYouStrip() part, row for row.
import assert from "node:assert/strict";
import test from "node:test";
import { forYouLines, stripRule, forYouStrip, stripPartLines } from "../../plugins/foryou/for-you-list.ts";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addItem, removeItem } from "../../plugins/foryou/items.ts";
import { addLive, dropLive, readLive, restoreLive, takeLive } from "../../plugins/foryou/live-strip.ts";

{ // flow-strip-layout
// brook 2026-11-22 (/strip): these rules describe the full strip; lean (the default) folds it to one line each.
{ const { createJiti: cj } = await import("jiti"); (await cj(import.meta.url).import("../../plugins/shared/strip-registry.ts")).applyStripPreset("full", false); }

const now = Date.parse("2026-11-05T12:00:00Z");
const r = (id, h) => ({ id, kind: "card", who: "W" + id, gist: "G" + id, full: "", source: "s", at: now - h * 3600e3, urgent: false });
const plain = (s) => s.replace(/\x1b\[[0-9;]*m/g, "");

test("every waiting card is its own row, no '+N older' counter (brook 11-08)", () => {
	// brook 2026-12-13: at rest the Mac shows ONE line, "4u N, K need you"; every row is in the ↓ popup.
	assert.deepEqual(forYouLines([r("a", 1), r("b", 30)], undefined, false, false, now), ["4u 2"]);
	const ten = [..."abcdefghij"].map((k, i) => ({ ...r(k, i + 1), urgent: i < 3 }));
	assert.deepEqual(forYouLines(ten, undefined, false, false, now), ["4u 10, 3 need you"]);
	const pop = forYouLines(ten, "a", false, false, now);
	assert.equal(pop.length, 9, "the popup: 8 rows and the keys line");
	assert.doesNotMatch(pop.join("\n"), /more/);
});

test("strip rules span the full width given (like the input box line)", () => {
	for (const w of [60, 120, 200]) assert.equal([...plain(stripRule(w))].length, w);
});

test("the todo list starts with its own full-width rule (divider between the 4u strip and the todo)", async () => {
	const { default: todo } = await import("../../plugins/todo/index.ts");
	const handlers = new Map(); let factory;
	const pi = { on: (n, f) => handlers.set(n, f), events: { on() {}, emit() {} }, registerTool(t) { this.tool = t; }, registerCommand() {}, registerShortcut() {}, registerFlag() {}, getFlag() {}, sendMessage() {}, appendEntry() {} };
	todo(pi);
	const ctx = { hasUI: true, ui: { setWidget: (k, f) => { if (k === "phi-todo") factory = f; }, setStatus() {}, notify() {} }, sessionManager: { getBranch: () => [], getEntries: () => [], buildContextEntries: () => [] } };
	await handlers.get("session_start")?.({}, ctx);
	await pi.tool.execute("t", { plan: [{ step: "Step one", status: "pending" }] }, undefined, undefined, ctx);
	const lines = factory({ requestRender() {} }, { fg: (_c, t) => t }).render(100).map(plain);
	assert.equal(lines[0], "─".repeat(100));
	assert.match(lines[1], /Step one/);
});
}

{ // flow-one-strip
const dir = () => { const d = mkdtempSync(join(tmpdir(), "fy-one-")); mkdirSync(join(d, "memory")); return d; };

test("the 4u badge has one source: the foryou strip count", async () => {
	const { remoteAppHtml: web } = await import("../../plugins/remote/web/build.ts");
	const badge = web.match(/function fyBadge\(\)\{const n=([^;]*);/)[1];
	assert.doesNotMatch(badge, /scr\('foryou'\)/, "no second count source");
	assert.match(badge, /forYou\.macStrip\?\.count/);
});
}

{ // flow-flat-strip (Mac half)
const dir = mkdtempSync(join(tmpdir(), "fy-flat-strip-"));
const a = addItem({ text: "Parker: confirm the Thursday demo", source: "Feishu · Parker" }, dir);
addItem({ text: "WISE talk: waiting on host", source: "Gmail" }, dir);
const c = addItem({ text: "Gone row", source: "Gmail" }, dir);
removeItem(c.id, "test", dir);
const part = forYouStrip(dir);

test("Mac: the strip is the flat list, text only, no groups or statuses", () => {
	assert.deepEqual(part.rows.map(r => r.text).sort(), ["Parker: confirm the Thursday demo", "WISE talk: waiting on host"]);
	assert.deepEqual(stripPartLines(part), ["4u 2"], "brook 12-13: one line at rest");
	assert.doesNotMatch(part.rows.map(r => r.text).join("\n"), /Overdue|Today|Older|urgent|due |on it|Do it|Gone row/);
});
}

{ // flow-live-strip-later (store half)
const dir = () => { const d = mkdtempSync(join(tmpdir(), "fy-later-")); mkdirSync(join(d, "memory")); return d; };

test("× (Later) sticks: the daemon re-forwarding the same chat does not bring the row back for 3 h", () => {
  const d = dir(), now = Date.now();
  const a = addLive(d, { source: "吴燕", sourceKey: "feishu:task", why: "Oak assigns Kestrel skill task" }, now);
  takeLive(a.id, d, true);
  addLive(d, { source: "吴燕", sourceKey: "feishu:task", why: "Oak assigns Kestrel skill task" }, now + 60_000);
  assert.deepEqual(readLive(d, now + 60_000), [], "re-forward is held");
  addLive(d, { source: "WeChat: K", sourceKey: "wechat:k", why: "other chat" }, now + 60_000);
  assert.equal(readLive(d, now + 60_000).length, 1, "other chats still show");
  addLive(d, { source: "吴燕", sourceKey: "feishu:task", why: "new ask" }, now + 4 * 3_600_000);
  assert.equal(readLive(d, now + 4 * 3_600_000).filter(x => x.sourceKey === "feishu:task").length, 1, "after 3 h it may show again");
});

test("Show/Reply do not hold the chat (only Later does)", () => {
  const d = dir();
  const a = addLive(d, { source: "X", sourceKey: "x", why: "a" });
  takeLive(a.id, d);
  addLive(d, { source: "X", sourceKey: "x", why: "b" });
  assert.equal(readLive(d).length, 1);
});

test("× Close (brook 11-08) drops the ask (undoable) and holds its chat 3 h, like the old Later", () => {
  const d = dir(), now = Date.now();
  const a = addLive(d, { source: "X", sourceKey: "x", why: "a" }, now);
  assert.ok(dropLive(a.id, d, now, true));
  addLive(d, { source: "X", sourceKey: "x", why: "again" }, now + 60_000);
  assert.deepEqual(readLive(d, now + 60_000), [], "held");
  assert.ok(restoreLive(a.id, d), "undo brings it back");
});
}
