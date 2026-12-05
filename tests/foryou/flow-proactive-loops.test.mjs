// @area 4u @speed commit
// Open loops: a reply moves a loop instead of leaving it stale; ✕ / done / "on it" from every view.
// brook 11-09: no later/waiting state; old ones read as pending.
import { fyItems, fyStatus, fyClose, fyAdd } from "../helpers/fy-db.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import * as __m11 from "../../plugins/foryou/hub.ts";
const { forYouHub, forYouRelayAllowed } = __m11;
import { appendFileSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { judgePrompt, needsYou, parseInbox, parseVerdict, pendingItems, updateLine } from "../../plugins/foryou/proactive.ts";
import * as __m12 from "../../plugins/foryou/proactive-store.ts";
const { actItem, answerCard, dismissItem, forYouView, readOpen, takeItem } = __m12;
import { relayAllowed } from "../../plugins/remote/transports/cloudflare/relay-agent.ts";

const DAY = 86_400_000;
const now = Date.parse("2026-10-09T10:00:00Z");
const loop = (id, extra = {}) => ({ id, at: "2026-10-09T08:34:00Z", title: `Loop ${id}`, why: "W", action: "A", refs: [], source: "王梓萱", sourceKey: "feishu:a", howToRead: "", status: "pending", ...extra });
const inbox = (...items) => { const d = mkdtempSync(join(tmpdir(), "pix-loops-")); writeFileSync(join(d, "inbox.jsonl"), items.map(i => JSON.stringify(i)).join("\n") + "\n"); return d; };

test("regression (brook 11-08, no later state): brook's reply 'by next week' keeps the loop needs-you with its due date; an old judge 'later' reads as needs", () => {
	const v = parseVerdict(JSON.stringify({ alerts: [], update: [{ id: "65b5", state: "later", title: "Test Databento for 王梓萱", due: "2026-10-16", button: "Start test" }], close: [] }));
	assert.deepEqual(v.update, [{ id: "65b5", state: "needs", title: "Test Databento for 王梓萱", due: "2026-10-16", button: "Start test" }]);
	const it = loop("65b5");
	const text = JSON.stringify(it) + "\n" + JSON.stringify(updateLine(it, v.update[0], now)) + "\n";
	const [moved] = parseInbox(text);
	assert.equal(moved.status, "pending"); assert.equal(moved.due, "2026-10-16"); assert.equal(moved.button, "Start test");
	assert.equal(pendingItems(text, now).length, 1, "still needs-you");
});

test("old 'waiting'/'later' loops read as pending; update 'needs' sets pending; a loop Pi is on stays on it", () => {
	const parked = loop("p", { status: "waiting", wakeAt: "2026-10-20T00:00:00Z" });
	const [old] = parseInbox(JSON.stringify(parked) + "\n");
	assert.equal(old.status, "pending"); assert.ok(needsYou(old, now));
	assert.equal(parseInbox(JSON.stringify(loop("l", { status: "later" })) + "\n")[0].status, "pending");
	const back = updateLine(parked, { id: "p", state: "needs" }, now);
	assert.equal(back.status, "pending");
	const onit = updateLine(loop("o", { status: "onit" }), { id: "o", state: "needs", due: "2026-10-16" }, now);
	assert.equal(onit.status, undefined, "keeps onit");
});

test("parseVerdict: 'no follow-up' alerts are dropped; fields are cleaned", () => {
	const v = parseVerdict(JSON.stringify({ alerts: [
		{ title: "徐涛补充交易期望值公式", action: "无需跟进，除非你想继续讨论策略评估。" },
		{ title: "FYI", action: "No follow-up needed" },
		{ title: "Real", action: "Draft reply", button: "  Draft reply ", due: "next week", state: "bogus" },
	], update: [{ title: "no id" }, { id: "x", state: "waiting", due: "2026-10-16" }] }));
	assert.deepEqual(v.alerts.map(a => a.title), ["Real"]);
	assert.equal(v.alerts[0].button, "Draft reply"); assert.equal(v.alerts[0].due, undefined); assert.equal(v.alerts[0].state, "needs");
	assert.deepEqual(v.update, [{ id: "x", state: "needs", due: "2026-10-16" }], "any state word maps to needs");
	assert.deepEqual(parseVerdict('{"alerts":[]}').update, []);
});

test("judgePrompt shows open loops from every source with their state, so duplicates merge", () => {
	const p = judgePrompt({ me: "brook", memory: "", source: { kind: "feishu", id: "t", name: "吴燕" }, context: [], fresh: [], now: "n",
		pending: [loop("65b5", { title: "Test Databento", status: "later", due: "2026-10-16" }), loop("ab", { status: "onit" })] });
	assert.match(p, /id=65b5: Test Databento \[needs him, due 2026-10-16\] \(from 王梓萱\)/);
	assert.match(p, /id=ab: Loop ab \[Pi is on it\]/);
	assert.match(p, /same thing as an open loop is the same loop: update it/);
	assert.match(p, /"update": \[/);
	assert.match(p, /"button"/);
});

test("store: ✕ drops a loop, @ takes it 'on it'; the view splits needs-you / on it / handled", () => {
	const dir = inbox(loop("a"), loop("b"), loop("c"), loop("d", { due: "2026-10-16" }));
	assert.equal(dismissItem("b", dir), true);
	assert.ok(takeItem("c", "sess-9", dir));
	const v = forYouView(dir, now);
	assert.deepEqual(v.pending.map(i => i.id).sort(), ["a", "d"]);
	assert.deepEqual(v.onit.map(i => [i.id, i.session]), [["c", "sess-9"]]);
	assert.equal("later" in v, false, "no later group");
	assert.deepEqual(v.handled.map(i => i.id), ["b"]);
	assert.deepEqual(readOpen(dir, now).map(i => i.id).sort(), ["a", "c", "d"], "@ offers every open loop");
	assert.equal(dismissItem("b", dir), false, "closed stays closed");
	fyClose(dir, "c");
	assert.equal(takeItem("c", "s", dir), undefined);
});





test("judge: a loop can carry a project folder; bad paths are dropped; the judge sees progress", () => {
	const v = parseVerdict(JSON.stringify({ alerts: [{ title: "T", action: "x", project: "~/workspace/mango/newsapp" }, { title: "U", action: "y", project: "newsapp" }], update: [{ id: "a", project: "/abs" }] }));
	assert.equal(v.alerts[0].project, "~/workspace/mango/newsapp"); assert.equal(v.alerts[1].project, undefined); assert.equal(v.update[0].project, "/abs");
	const p = judgePrompt({ me: "b", memory: "", source: { kind: "feishu", id: "c", name: "G" }, context: [], fresh: [], now: "", pending: [loop("a", { note: "- d: one\n- d: two" })] });
	assert.match(p, /progress: - d: two/);
	assert.match(p, /"project" is the folder/);
});





test("work sessions are told how to move a loop on (next) or leave a note", async () => {
	const { actPrompt } = await import("../../plugins/foryou/proactive.ts");
	const p = actPrompt(loop("z"), "/tmp/x");
	assert.match(p, /PIX_PROACTIVE_DIR=\/tmp\/x node .*foryou\/daemon\.ts note z "/);
	assert.match(p, /foryou\/daemon\.ts next z "<1-3 word outcome button/);
});

test("parseVerdict: a group question aimed at someone else (no @, reply, or name) is not brook's loop", () => {
	const v = parseVerdict(JSON.stringify({ alerts: [
		{ title: "回答：接入Claude是否用CLI", action: "Reply in group", for: "others", evidence: "follows 张三's Grok Bot share", refs: ["9"] },
		{ title: "Who uses CLI?", action: "Reply", for: "me", evidence: "", refs: ["9"] },
		{ title: "Ship newsapp by Fri", action: "Plan", for: "project", evidence: "memory: brook owns newsapp", due: "2026-10-16" },
		{ title: "Reply to 彭博", action: "Answer", for: "me", evidence: "@brook in id=12" },
		{ title: "Send deck", action: "Send", for: "promise", evidence: "brook said he'd send it" },
	] }));
	assert.deepEqual(v.alerts.map(a => a.title), ["Ship newsapp by Fri", "Reply to 彭博", "Send deck"]);
	assert.equal(v.alerts[0].due, "2026-10-16");
});

test("judgePrompt: group chats demand recipient evidence; questions after someone else's share are theirs", () => {
	const p = judgePrompt({ me: "brook", memory: "", source: { kind: "wechat", id: "g@chatroom", name: "WeChat: AI群", chat: "group" }, context: [{ id: "1", time: "t", sender: "张三", text: "分享我的 Grok Bot 工作流" }], fresh: [{ id: "2", time: "t", sender: "李四", text: "你接入claude是用cli吗？" }], pending: [], now: "n" });
	assert.match(p, /\[wechat, group chat\]/);
	assert.match(p, /When unsure who it is for, create nothing/);
	assert.match(p, /"for": "me\|project\|promise", "evidence"/);
	assert.match(p, /deadlines, and promises that matter to his projects/);
});




test("tapping Do it three times shows one 'You: Do it' comment", async () => {
	const dir = mkdtempSync(join(tmpdir(), "fy-dupe-"));
	const note = ["- 2026-10-26: brook tapped: Do it", "- 2026-10-26: checking", "- 2026-10-26: brook tapped: Do it", "- 2026-10-26: brook tapped: Do it"].join("\n");
	appendFileSync(join(dir, "inbox.jsonl"), JSON.stringify({ id: "t1", at: "2026-10-26T00:00:00Z", title: "x", why: "y", source: "WeChat", status: "pending", refs: [], note }) + "\n");
	const it = forYouView(dir).pending.find(i => i.id === "t1");
	assert.equal(it.thread.filter(e => e.kind === "you" && e.text === "Do it").length, 1);
});


