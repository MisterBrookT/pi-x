// @area 4u @speed commit
// @passes-on-base 12-05 B v2: only tests of removed code (card prefill, trackTurn, fetch streak, card fields) were deleted
// brook 2026-11-12, Phi 4u source fixes, picked "All 5" (no age-based expiry):
// "1. Date-bound items auto-close once their date has passed (only items with an explicit date/deadline; never by age).
//  2. Cross-channel close: check brook's recent replies to the same person in any channel (name or alias match, people table).
//  3. Items made by 4u/sessions (not from a person's message) go to a separate backlog, not the 4u list brook sees.
//  4. Feishu meeting notes go through the filter; at most one summary item per meeting, none if no todo for brook.
//  5. WeChat groups default muted unless marked work/lab (opt-in list in config); after 2 consecutive wechat-cli fetch errors on one chat, raise one alert."
// (brook 12-13: the strip cap stripMax is gone; the Mac strip at rest is one summary line.)
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isBacklog, meetingsForBrook, wechatGroupMuted } from "../../plugins/foryou/source-rules.ts";
import { configDefaults } from "../../plugins/shared/config.ts";
import { addItem, listItems, backlogItems } from "../../plugins/foryou/items.ts";
import { stripPartLines, forYouStrip } from "../../plugins/foryou/for-you-list.ts";

const now = Date.parse("2026-11-12T04:00:00Z"); // 12:00 Shanghai
const it = (o) => ({ id: "x", at: "2026-10-01T00:00:00Z", title: "t", status: "pending", source: "s", sourceKey: "k", ...o });

test("3. items made by 4u or a session go to the backlog, not brook's list; a person's message stays", () => {
	const d = mkdtempSync(join(tmpdir(), "fy-bl-")); 	addItem({ text: "Parker asks for the demo", source: "WeChat: Parker", sourceKey: "wechat:a" }, d, undefined, { kind: "direct-prompt" });
	addItem({ text: "mlkit audit: go?", source: "4u" }, d, undefined, { kind: "direct-prompt" });
	addItem({ text: "RustDesk setup", source: "Phi session" }, d, undefined, { kind: "direct-prompt" });
	addItem({ text: "Weekly review", source: "4u", sourceKey: "foryou:filter-review" }, d, undefined, { kind: "direct-prompt" });
	assert.deepEqual(listItems(d).map(i => i.text).sort(), ["Parker asks for the demo", "Weekly review"]);
	assert.deepEqual(backlogItems(d).map(i => i.text).sort(), ["RustDesk setup", "mlkit audit: go?"]);
	assert.equal(isBacklog({ source: "For you" }), true);
	assert.equal(isBacklog({ source: "Feishu: Noel" }), false);
});

test("4. a meeting goes on only with an open todo for brook (⭐)", () => {
	const m = (id, text) => ({ id, time: "t", sender: "Feishu meeting notes", text });
	const fresh = [m("a", "周会\n\n待办：\n- [ ] 赵敏56 写文档"), m("b", "Kestrel\n\n待办：\n- [ ] ⭐ 王小明 发报告"), m("c", "x\n- [x] ⭐ done")];
	assert.deepEqual(meetingsForBrook(fresh).map(x => x.id), ["b"]);
});

test("5. WeChat groups are muted unless opted in; private chats and other kinds are never muted by this", () => {
	const g = (name, id = "1@chatroom") => ({ kind: "wechat", id, name: `WeChat: ${name}`, chat: "group" });
	const work = ["Mango", "mango", "Kestrel", "10000000007@chatroom"]; // config foryou.wechatWorkGroups
	assert.equal(wechatGroupMuted(g("盟军四人帮"), work), true);
	assert.equal(wechatGroupMuted(g("mango-dev"), work), false);
	assert.equal(wechatGroupMuted(g("Kestrel 内测"), work), false);
	assert.equal(wechatGroupMuted(g("whatever", "10000000007@chatroom"), work), false, "opt in by id");
	assert.equal(wechatGroupMuted(g("mango-dev")), true, "default: every group muted");
	assert.equal(wechatGroupMuted(g("盟军四人帮"), ["盟军"]), false, "config list replaces the default");
	assert.equal(wechatGroupMuted({ kind: "wechat", id: "w", name: "WeChat: 胡军", chat: "private" }), false);
	assert.equal(wechatGroupMuted({ kind: "feishu", id: "f", name: "x", chat: "group" }), false);
	assert.deepEqual(configDefaults().foryou.wechatWorkGroups, [], "the user's list lives in their config.json foryou.wechatWorkGroups");
});

// brook 2026-12-13: "Remove foryou.stripMax and the '+N more' code." The Mac strip at rest is one summary line.
test("Mac strip at rest: one line '4u N', no cap, no '+N more'", () => {
	const d = mkdtempSync(join(tmpdir(), "fy-max-")); 	for (let i = 0; i < 6; i++) addItem({ text: `Ask ${i}`, source: `WeChat: P${i}`, sourceKey: `wechat:p${i}` }, d, undefined, { kind: "direct-prompt" });
	assert.deepEqual(stripPartLines(forYouStrip(d)), ["4u 6"]);
});
