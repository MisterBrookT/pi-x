import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { filterPrompt, parseFilter, forwardPrompt, reviewPrompt } from "../plugins/foryou/forward.ts";
import { trackTurn, activityFile, remindItem, createItem, waitingCards, coordinatorContext } from "../plugins/foryou/proactive-store.ts";
import { parseInbox } from "../plugins/foryou/proactive.ts";

const src = { name: "新闻群", kind: "feishu", chat: "group", project: "~/w/news" };
const msg = (id, sender, text) => ({ id, time: "2026-10-15 19:17", sender, text });

test("filter: asks only pass or drop, and names the @someone-else rule", () => {
  const p = filterPrompt({ me: "王小明", source: src, context: [], fresh: [msg("m1", "高峰64", "@薛凯 训练时是不是这样")], memory: "", lines: "- bench" });
  assert.match(p, /an @mention of another person makes that question theirs/);
  assert.match(p, /\[m1\].*@薛凯/);
  assert.deepEqual(parseFilter('ok {"pass": true, "why": "asks him", "ids": ["m1"]}'), { pass: true, why: "asks him", ids: ["m1"] });
  assert.equal(parseFilter("{\"why\": 1}"), undefined);
  assert.equal(parseFilter("nope"), undefined);
});

test("forward: one message to For you with every passed batch, marked messages, and what to do", () => {
  const t = forwardPrompt([{ source: src, sourceKey: "feishu:c1", fresh: [msg("m1", "Oak", "曲线啥时候出"), msg("m2", "x", "哈哈")], context: [], why: "Oak asks him", ids: ["m1"], howToRead: "lark-cli …" }], new Date("2026-10-18T02:00:00Z"));
  assert.match(t, /^\[For you: new messages, 2026-10-18 02:00\]/);
  assert.match(t, /### 新闻群 \(source key feishu:c1\), project ~\/w\/news/);
  assert.match(t, /▸ \[m1\].*Oak: 曲线啥时候出/);
  assert.match(t, /  \[m2\]/);
  assert.match(t, /loops tool "create"/);
  assert.match(t, /ONE short message/);
});

test("create: For you puts a card on the list; it shows like any card; bad input is refused", async t => {
  const dir = await mkdtemp(join(tmpdir(), "fy-fwd-")); t.after(() => rm(dir, { recursive: true, force: true }));
  assert.equal(createItem({ title: "", why: "w", source: "s" }, dir), undefined);
  const it = createItem({ title: "回复 Oak 曲线", why: "Oak 问曲线", source: "新闻群", sourceKey: "feishu:c1", refs: ["m1"], line: "bench", due: "2026-10-20", choices: [{ label: "Ask mango", run: "s1" }], prepared: "mango 已跑完" }, dir);
  const [saved] = parseInbox(readFileSync(join(dir, "inbox.jsonl"), "utf8"));
  assert.equal(saved.id, it.id); assert.equal(saved.status, "pending"); assert.equal(saved.line, "bench"); assert.equal(saved.due, "2026-10-20");
  const [card] = waitingCards(dir, [{ id: "s1", name: "mango", cwd: "/" }]);
  assert.equal(card.title, "回复 Oak 曲线"); assert.equal(card.prepared, "mango 已跑完"); assert.equal(card.choices[0].name, "mango");
  assert.match(coordinatorContext(dir), /cheap filter[\s\S]*You are the one who decides/);
});

test("remind: a done loop comes back as a card at the set time; past or bad times are refused", async t => {
  const dir = await mkdtemp(join(tmpdir(), "fy-rem-")); t.after(() => rm(dir, { recursive: true, force: true }));
  const it = createItem({ title: "ZIA interview", why: "final round", source: "Gmail" }, dir);
  const now = new Date("2026-10-17T03:00:00Z");
  assert.equal(remindItem(it.id, "2026-10-17T02:00:00Z", "x", dir, now), false);
  assert.equal(remindItem(it.id, "soon", "x", dir, now), false);
  assert.equal(remindItem(it.id, "2026-10-17T05:55:00Z", "Interview at 14:15", dir, now), true);
  const last = parseInbox(readFileSync(join(dir, "inbox.jsonl"), "utf8")).find(i => i.id === it.id);
  assert.equal(last.status, "waiting"); assert.equal(last.wakeAt, "2026-10-17T05:55:00.000Z"); assert.equal(last.action, "Interview at 14:15");
});

test("notebook: turn ends go to the activity page; the prompt carries only the memory index plus where to read more", async t => {
  const dir = await mkdtemp(join(tmpdir(), "fy-nb-")); t.after(() => rm(dir, { recursive: true, force: true }));
  const { writeFileSync, mkdirSync } = await import("node:fs");
  mkdirSync(join(dir, "memory", "people"), { recursive: true });
  writeFileSync(join(dir, "memory", "index.md"), "# brook\n- Prefers Cmd shortcuts\n");
  writeFileSync(join(dir, "memory", "people", "Noel.md"), "# Noel\n- Works on Kestrel\n- SECRET-DETAIL prefers mornings\n");
  trackTurn({ id: "s1", name: "mango", cwd: "/w/mango" }, "Backtest finished. More text.", dir, new Date("2026-10-17T05:00:00Z"));
  const [e] = readFileSync(activityFile(dir), "utf8").trim().split("\n").map(JSON.parse);
  assert.deepEqual(e, { at: "2026-10-17T05:00:00.000Z", session: "mango", cwd: "/w/mango", did: "Backtest finished." });
  const p = coordinatorContext(dir);
  assert.match(p, /Prefers Cmd shortcuts/);
  assert.match(p, /people\/Noel/, "the card is listed");
  assert.doesNotMatch(p, /SECRET-DETAIL/, "but not loaded");
  assert.match(p, /activity\.jsonl: what every Pi session did lately/);
});

test("handoff: a live session on the chat board gets a chat handoff from for-you, not the hub queue", async t => {
  const { actItem } = await import("../plugins/foryou/proactive-store.ts");
  const { sendChat, boardNameFor } = await import("../plugins/core/chat-board.ts");
  const { mkdirSync, writeFileSync, readdirSync } = await import("node:fs");
  const dir = await mkdtemp(join(tmpdir(), "fy-ho-")); t.after(() => rm(dir, { recursive: true, force: true }));
  const chat = join(dir, "chat");
  mkdirSync(join(chat, "mango-2"), { recursive: true });
  writeFileSync(join(chat, "mango-2", "me.json"), JSON.stringify({ name: "mango-2", cwd: "/w/mango", pid: process.pid, at: 1 }));
  assert.equal(boardNameFor({ name: "mango", cwd: "/w/mango" }, chat), "mango-2");
  assert.equal(boardNameFor({ name: "mango", cwd: "/elsewhere" }, chat), undefined);
  // Same folder, same name: the board entry of THIS session wins, not the bare "mango" (the bug: work went to the wrong session).
  for (const [n, sid] of [["mango", "A"], ["mango-3", "C"]]) { mkdirSync(join(chat, n), { recursive: true }); writeFileSync(join(chat, n, "me.json"), JSON.stringify({ name: n, cwd: "/w/mango", pid: process.pid, session: sid, at: 1 })); }
  assert.equal(boardNameFor({ id: "C", name: "mango", cwd: "/w/mango" }, chat), "mango-3");
  assert.equal(boardNameFor({ id: "A", name: "mango", cwd: "/w/mango" }, chat), "mango");
  for (const n of ["mango", "mango-3"]) rm(join(chat, n), { recursive: true, force: true });
  await new Promise(r => setTimeout(r, 50));
  const it = createItem({ title: "Run backtest", why: "Oak asks", source: "群", project: "/w/mango" }, dir);
  const queued = [];
  const done = await actItem(it.id, { dir, live: [{ id: "s1", name: "mango", cwd: "/w/mango" }], into: "s1", send: (s, x) => (queued.push(s), true),
    boardName: s => boardNameFor(s, chat), chat: (f, to, k, x) => sendChat(f, to, k, x, chat) });
  assert.equal(done.status, "onit");
  assert.deepEqual(queued, [], "hub queue not used");
  const [f] = readdirSync(join(chat, "mango-2", "inbox"));
  const note = JSON.parse(readFileSync(join(chat, "mango-2", "inbox", f), "utf8"));
  assert.equal(note.from, "for-you"); assert.equal(note.kind, "handoff"); assert.match(note.text, /Run backtest/);
});

test("review: hourly prompt lists every open card and asks For you to check what changed, without acting outward", () => {
  const p = reviewPrompt({ open: [{ id: "a1", title: "Reply Oak", status: "pending", at: "x", due: "2026-10-18" }, { id: "b2", title: "Backtest", status: "onit", at: "x", session: "mango" }], since: "2026-10-17T06:00:00Z", now: new Date("2026-10-17T07:00:00Z") });
  assert.match(p, /^\[For you: hourly review, 2026-10-17 07:00; last review 2026-10-17 06:00\]/);
  assert.match(p, /id=a1 \[pending, due 2026-10-18\] Reply Oak/);
  assert.match(p, /id=b2 \[onit, mango\] Backtest/);
  assert.match(p, /brook may have done it himself[\s\S]*close it/);
  assert.match(p, /Do not start work and do not send anything/);
});

test("regression: brook's own reply in a chat with an open item reaches For you as his, under any of his names", async () => {
  const { mineClosing } = await import("../plugins/foryou/forward.ts");
  const { isMe, planBatch } = await import("../plugins/foryou/proactive.ts");
  // His real sender names seen in the logs; config me is "王小明".
  for (const n of ["brookzz", "王小明 某大学 brook", "王小明", "小 brook"]) assert.ok(isMe(n, "王小明"), n);
  for (const n of ["孙丽61", "Oak", "brooklyn", ""]) assert.ok(!isMe(n, "王小明"), n);
  const fresh = [msg("9", "brookzz", "机票买好了")];
  assert.deepEqual(mineClosing(fresh, "王小明", 1).map(m => m.id), ["9"], "skips the cheap filter");
  assert.deepEqual(mineClosing(fresh, "王小明", 0), [], "no open item here: nothing to close");
  assert.equal(planBatch(fresh, "8", "王小明", 0).judge, false, "his own chatter alone is free");
  const text = forwardPrompt([{ source: src, sourceKey: "k", fresh, context: [], why: "", ids: ["9"], howToRead: "" }], new Date(), "王小明");
  assert.match(text, /brookzz \(me = brook\): 机票买好了/);
  assert.match(text, /from brook himself .* close it/);
});

test("categories: every line has one of five fixed kinds; For you sets it, old lines get a sensible guess", async () => {
  const { KINDS, guessKind, parseLineEdits, applyLineEdits, linesForPrompt } = await import("../plugins/foryou/proactive-lines.ts");
  assert.deepEqual([...KINDS], ["research", "launch", "phd", "personal", "admin"]);
  assert.equal(guessKind({ id: "kestrel-launch", name: "Kestrel launch" }), "launch");
  assert.equal(guessKind({ id: "benchmark", name: "Benchmark / eval" }), "research");
  assert.equal(guessKind({ id: "phd", name: "PhD / school" }), "phd");
  assert.equal(guessKind({ id: "accountkit", name: "accountkit" }), "admin");
  const e = parseLineEdits([{ id: "x", name: "X", state: "s", kind: "launch" }, { id: "y", name: "Y", state: "s", kind: "random" }]);
  assert.equal(e[0].kind, "launch"); assert.equal(e[1].kind, undefined, "unknown kinds are refused");
  const { lines } = applyLineEdits([], e);
  assert.match(linesForPrompt(lines), /line=x "X" kind=launch/);
});

test("Do it / Discuss: For you gets the task and decides how; the tap is recorded on the item", async () => {
  const dir = await mkdtemp(join(tmpdir(), "fy-do-"));
  try {
    const { answerCard } = await import("../plugins/foryou/proactive-store.ts");
    const id = createItem({ title: "Reply to Oak", why: "he asked", source: "Feishu: Oak", action: "answer him" }, dir).id;
    const r = answerCard(id, "do", { dir });
    assert.match(r.here, /Decide how: do it yourself .* or hand it/);
    assert.match(readFileSync(join(dir, "inbox.jsonl"), "utf8"), /brook tapped: Do it/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
