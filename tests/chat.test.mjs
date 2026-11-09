// @area chat @speed fast
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";
const jiti = createJiti(import.meta.url);
const chat = await jiti.import("../plugins/chat/chat.ts");
const { format } = await jiti.import("../plugins/chat/index.ts");
// Waits past chat.ts's 5 s drain poll: fs.watch can miss an event under full-suite load, and a 2 s cap failed then
// (1 in 3 on main, 11-10; 4u: no flaky tests, fix the cause).
const wait = async (f) => { for (let i = 0; i < 350 && !f(); i++) await new Promise((r) => setTimeout(r, 20)); };
const peer = (name, extra = {}) => ({ name, cwd: "/x", pid: process.pid, at: 0, status: "idle", doing: "", claims: [], ...extra });

// Rule (brook, AGENTS.md before 11-09): the chat tool has one kind: every message wakes the receiver (idle: new turn;
// busy: after the current turn); answer on the same thread. Old kinds (note/ask/handoff/reply) are still accepted and map to chat.
test("board, names, claims, kinds, hop limit, and mail that waits for a restart", async () => {
  const root = mkdtempSync(join(tmpdir(), "chat-"));
  const got = { bench: [], book: [] };
  const rb = chat.join_(peer("bench", { doing: "rescore", claims: ["/r/kbench.py", "a800c"] }), (n) => got.bench.push(n), root);
  const rk = chat.join_(peer("book"), (n) => got.book.push(n), root);
  assert.deepEqual(chat.board(root).map((p) => p.name), ["bench", "book"]);
  assert.equal(chat.claimName("bench", 999999, root), "bench-2", "live name is not reused");
  assert.equal(chat.owner("/r/kbench.py", "book", root)?.name, "bench");
  assert.equal(chat.owner("A800C", "book", root)?.name, "bench", "claims match case-insensitively");
  assert.equal(chat.owner("/r/kbench.py", "bench", root), undefined, "own claims do not block");
  assert.equal(chat.find("be", root, "book"), "bench");

  const ask = chat.send("book", "bench", "ask", "OK to merge?", {}, root);
  await wait(() => got.bench.length);
  assert.equal(got.bench[0].kind, "ask"); assert.equal(chat.wakes(got.bench[0]), true);
  chat.send("bench", "book", "reply", "yes", { thread: ask.thread, hop: 1 }, root);
  await wait(() => got.book.length);
  assert.equal(got.book[0].thread, ask.thread);
  assert.equal(chat.wakes({ kind: "note", hop: 0 }), true, "chat is chat: old notes wake too");
  assert.equal(chat.wakes({ kind: "reply", hop: chat.MAX_HOPS }), false, "hop limit stops waking");
  assert.match(format({ kind: "reply", from: "x", thread: "t", hop: chat.MAX_HOPS, text: "hi" }), /reply limit/);

  rb.close();  // bench restarts: off the board, claims gone, mail waits
  assert.deepEqual(chat.board(root).map((p) => p.name), ["book"]);
  assert.equal(chat.owner("/r/kbench.py", "book", root), undefined);
  assert.equal(chat.find("bench", root, "book"), "bench", "a gone session is still addressable");
  chat.send("book", "bench", "note", "while you were away", {}, root);
  assert.equal(chat.claimName("bench", 4242, root), "bench", "a restart gets its name back");
  const again = [];
  const rb2 = chat.join_(peer("bench"), (n) => again.push(n), root);
  await wait(() => again.length);
  assert.equal(again[0].text, "while you were away");
  const { readFileSync, writeFileSync, mkdirSync } = await import("node:fs");
  const log = readFileSync(join(root, "log.md"), "utf8");
  assert.equal(log.match(/OK to merge\?/g).length, 1, "logged once by the sender");
  // An unlogged message from an old sender is logged on receipt.
  writeFileSync(join(root, "bench", "inbox", "1-old.json"), JSON.stringify({ id: "old", from: "legacy", kind: "reply", text: "from old code", thread: "t", hop: 1, at: Date.now() }));
  await wait(() => again.length > 1);
  assert.match(readFileSync(join(root, "log.md"), "utf8"), /legacy → bench, reply[\s\S]*from old code/);
  rb2.close(); rk.close();
});

test("names: a session gets its own board name back by session id; a numbered family stays numbered", () => {
  const root = mkdtempSync(join(tmpdir(), "chat-names-"));
  const r1 = chat.join_(peer("mango-1", { session: "S1", pid: 0 }), () => {}, root); r1.close();
  assert.equal(chat.claimName("mango", 4242, root, "S1"), "mango-1", "renamed session keeps mango-1");
  const live = chat.join_(peer("mango-1", { session: "S1" }), () => {}, root);
  assert.equal(chat.claimName("mango", 4243, root, "S9"), "mango-2", "no bare 'mango' once numbered");
  live.close();
  assert.equal(chat.claimName("pix", 4244, root, "S2"), "pix", "unnumbered families keep the plain name");
});

test("title: the terminal tab shows the board name, '<name>' with no prefix, and is re-applied when Pi resets it", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "chat-title-"));
  process.env.PIX_CHAT_DIR = root; t.after(() => { delete process.env.PIX_CHAT_DIR; });
  const registerChat = await jiti.import("../plugins/chat/index.ts", { default: true });
  const handlers = {}, titles = [];
  registerChat({ events: { on() {}, emit() {} }, on: (e, f) => { (handlers[e] ??= []).push(f); }, registerTool() {}, registerMessageRenderer() {}, sendMessage() {}, getSessionName: () => "mango" });
  const ctx = { cwd: "/w/mango", hasUI: true, sessionManager: { getSessionId: () => "S1" }, ui: { setStatus() {}, setTitle: (x) => titles.push(x) } };
  for (const f of handlers.session_start) f({}, ctx);
  t.after(() => { for (const f of handlers.session_shutdown) f({}, ctx); });
  assert.equal(titles.at(-1), "mango");
  titles.length = 0;
  for (const f of handlers.session_info_changed) f({}, ctx);
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(titles, ["mango"]);
});

test("names: folder name only; an old task-title name is replaced; 4u is \"4u\" (11-08)", () => {
  const root = mkdtempSync(join(tmpdir(), "chat-names2-"));
  assert.equal(chat.nameBase("/Users/x/workspace/tools/kaji", "loop-a48c0460"), "kaji");
  assert.equal(chat.nameBase("/Users/x/4u", "pix-foryou"), "4u");
  const old = chat.join_(peer("polish-kaji-multi-account-u", { session: "L1", pid: 0, cwd: "/k/kaji" }), () => {}, root); old.close();
  assert.equal(chat.claimName("kaji", 5151, root, "L1"), "kaji", "title-slug name is dropped for the folder name");
  const live = chat.join_(peer("kaji", { session: "L1" }), () => {}, root);
  assert.equal(chat.claimName("kaji", 5152, root, "L2"), "kaji-2");
  live.close();
});

test("task names: a session renamed to news-infra keeps it across restarts, and its old name forwards mail and lookups", async () => {
  const root = mkdtempSync(join(tmpdir(), "chat-rename-"));
  const got = [];
  let room = chat.join_(peer("mango-1", { session: "S1" }), (n) => got.push(n), root);
  const other = chat.join_(peer("for-you", { session: "F" }), () => {}, root);
  room = room.rename("news-infra");
  assert.deepEqual(chat.board(root).map((p) => p.name), ["for-you", "news-infra"], "old name leaves the board");
  assert.equal(chat.find("mango-1", root, "for-you"), "news-infra", "old name resolves to the new one");
  assert.equal(chat.find("news", root, "for-you"), "news-infra", "prefix works");
  chat.send("for-you", "mango-1", "ask", "ping", {}, root);
  await wait(() => got.length);
  assert.equal(got[0]?.text, "ping", "mail to the old name arrives");
  room.close();
  assert.equal(chat.claimName("mango", 4242, root, "S1"), "news-infra", "restart keeps the task name, not mango-N");
  assert.equal(chat.nameFree("news-infra", "S9", root), true, "a dead holder frees the name");
  const back = chat.join_(peer("news-infra", { session: "S1", chosen: true }), () => {}, root);
  assert.equal(chat.nameFree("news-infra", "S9", root), false, "a live one does not");
  assert.equal(chat.claimName("mango", 4243, root, "S7"), "mango", "the folder family is untouched");
  back.close(); other.close();
});

// brook 11-09: "only steer is needed, that is much more simple". Every chat message to a live session arrives like a
// user steer: busy, at its next step mid-job (not after the turn); idle, it starts a turn; /talk on still queues it.
test("chat delivery is a steer: busy receiver gets it before its turn ends; idle gets a turn; talk on queues", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "chat-steer-"));
  process.env.PIX_CHAT_DIR = root; t.after(() => { delete process.env.PIX_CHAT_DIR; });
  process.env.PIX_HOME = root;  // talk state file stays in the temp dir
  const { setTalk } = await jiti.import("../plugins/core/talk.ts");
  setTalk(false);
  const registerChat = await jiti.import("../plugins/chat/index.ts", { default: true });
  // A receiver shaped like Pi's sendCustomMessage: streaming + steer -> next step; streaming + followUp -> after the turn.
  const rx = { streaming: false, steps: [], turns: [], after: [] };
  const sendMessage = (m, o) => {
    if (rx.streaming && o?.triggerTurn !== false) (o?.deliverAs === "followUp" ? rx.after : rx.steps).push(m.details.text);
    else if (o?.triggerTurn) rx.turns.push(m.details.text);
  };
  const handlers = {};
  registerChat({ events: { on() {}, emit() {} }, on: (e, f) => { (handlers[e] ??= []).push(f); }, registerTool() {}, registerMessageRenderer() {}, sendMessage, getSessionName: () => "steerer" });
  const ctx = { cwd: "/w/steerer", hasUI: false, sessionManager: { getSessionId: () => "STEER1" } };
  for (const f of handlers.session_start) f({}, ctx);
  t.after(() => { setTalk(false); for (const f of handlers.session_shutdown) f({}, ctx); delete process.env.PIX_HOME; });
  const me = chat.board(root).find((p) => p.session === "STEER1").name;
  const all = () => rx.steps.length + rx.turns.length + rx.after.length;

  rx.streaming = true;  // busy: mid-job
  chat.send("4u", me, "chat", "stop, use the new path", {}, root);
  await wait(() => all() >= 1);
  assert.deepEqual(rx.steps, ["stop, use the new path"], "busy: steered into the running turn");
  assert.deepEqual(rx.after, [], "not held until the turn ends");

  rx.streaming = false;  // idle
  chat.send("4u", me, "chat", "new task", {}, root);
  await wait(() => all() >= 2);
  assert.deepEqual(rx.turns, ["new task"], "idle: starts a turn");

  setTalk(true);  // talk mode: queued, not delivered
  chat.send("4u", me, "chat", "later please", {}, root);
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(all(), 2, "talk on: queued");
  assert.equal(setTalk(false).delivered, 1);
  assert.deepEqual(rx.turns, ["new task", "later please"], "talk off: the queue comes in");
});
