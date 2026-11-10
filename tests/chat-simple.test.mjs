// @area chat @speed fast
// brook 11-10 ("yes, that's feel right. ship it"): "one conversation per pair of sessions, like a WeChat chat.
// If the last message is mine, I'm waiting, so checks run." The chat tool has send, close and board; no threads,
// no wait/kind/keep/grant/label, no hop limit, no FYI rule. Old fields are not in the schema (11-10) but calls carrying them still work.
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";
process.env.PIX_HOME = mkdtempSync(join(tmpdir(), "chat-simple-home-"));
const jiti = createJiti(import.meta.url);
const W = await jiti.import("../plugins/chat/waiting.ts");
const chat = await jiti.import("../plugins/chat/chat.ts");
const { default: registerChat, format } = await jiti.import("../plugins/chat/index.ts", {});
const M = 60_000, empty = { waits: [], notices: [] };
const until = async (f) => { for (let i = 0; i < 350 && !f(); i++) await new Promise((r) => setTimeout(r, 20)); };

function session(t, name, root) {
  const handlers = {}, tools = {}, status = new Map(), got = [];
  registerChat({ events: { on() {}, emit() {} }, on: (e, f) => { (handlers[e] ??= []).push(f); }, registerTool: (x) => { tools[x.name] = x; }, registerMessageRenderer() {},
    sendMessage: (m, o) => got.push({ m, o }), getSessionName: () => name });
  const ctx = { cwd: `/w/${name}`, hasUI: true, sessionManager: { getSessionId: () => `id-${name}` }, ui: { setStatus: (k, v) => v === undefined ? status.delete(k) : status.set(k, v) } };
  for (const f of handlers.session_start) f({}, ctx);
  t.after(() => { for (const f of handlers.session_shutdown) f({}, ctx); });
  const run = async (p) => (await tools.chat.execute("1", p, undefined, undefined, ctx));
  return { tools, status, got, run, waits: () => W.loadWaiting(W.waitingPath(root, name)).waits, tick: () => { for (const f of handlers.session_start) f({}, ctx); } };
}

test("waiting rule: I wait on a peer exactly when the last message between us is mine and I have not closed it", () => {
  let w = W.sentNote(empty, { to: "pix", at: 0, message: "please fix the spinner" }, true);
  assert.deepEqual(w.waits.map(x => x.to), ["pix"]);
  assert.equal(w.waits[0].what, "fix the spinner", "label from the message, no label field");
  w = W.sentNote(w, { to: "pix", at: 10 * M, message: "and the footer" }, true);
  assert.equal(w.waits.length, 1, "one conversation per pair: a second message is still one wait");
  assert.equal(w.waits[0].check.next, 40 * M, "sending again restarts the clock");
  assert.equal(W.receivedNote(w, { from: "pix" }).waits.length, 0, "a reply stops the waiting; no thanks needed");
  assert.equal(W.receivedNote(w, { from: "bench" }).waits.length, 1, "someone else's message does not");
  assert.equal(W.closeWaits(w, "pix").w.waits.length, 0, "close stops it");
});

test("check schedule: 30 min, then 60 min, then the agent picks (close, send, or one custom checkMinutes)", () => {
  const peers = new Map([["pix", "busy"]]);
  let r = W.tick(W.sentNote(empty, { to: "pix", at: 0 }, true), peers, 29 * M);
  assert.deepEqual(r.wakes, []);
  r = W.tick(r, peers, 30 * M);
  assert.equal(r.wakes.length, 1); assert.match(r.wakes[0], /^Check on pix: no reply for 30 min/);
  assert.equal(r.waits[0].check.next, 90 * M, "then 60 min");
  r = W.tick(r, peers, 90 * M);
  assert.match(r.wakes[0], /chat close to="pix"[\s\S]*checkMinutes=N/);
  assert.equal(r.waits[0].check.next, W.NO_CHECK);
  assert.deepEqual(W.tick(r, peers, 900 * M).wakes, [], "no more automatic checks");
  assert.equal(r.waits.length, 1, "still waiting");
  const picked = W.setCheck(r, "pix", 45, 100 * M).w;
  assert.equal(W.tick(picked, peers, 145 * M).wakes.length, 1, "the picked check fires once");
});

test("the peer exiting or stopping without replying still wakes the sender at once", () => {
  const w = W.sentNote(empty, { to: "pix", at: 0 }, true);
  const gone = W.tick(W.tick(w, new Map(), M), new Map(), M + W.GONE_GRACE_MS);
  assert.match(gone.wakes[0], /pix left without replying/); assert.equal(gone.waits.length, 0);
  let r = W.tick(w, new Map([["pix", "busy"]]), M);
  r = W.tick(r, new Map([["pix", "idle"]]), 2 * M);
  r = W.tick(r, new Map([["pix", "idle"]]), 2 * M + W.IDLE_GRACE_MS);
  assert.match(r.wakes[0], /pix stopped working without replying/);
  assert.equal(W.stoppedText(r), "pix stopped without replying");
  // A reply already in the inbox (not read yet) means it did not stop without replying.
  const heard = W.tick(W.tick(w, new Map([["pix", "busy"]]), M), new Map([["pix", "idle"]]), 2 * M, new Map([["pix", M]]));
  assert.equal(heard.waits.length, 0);
});

test("delivered format: '[chat from \"pix\"]', the text, one short reply line; no thread anywhere", () => {
  assert.equal(format({ from: "pix", text: "done" }),
    '[chat from "pix"]\n\ndone\n\nAnswer with chat send to="pix" if needed; no reply needed when nothing is open.');
  assert.doesNotMatch(format({ from: "pix", text: "x", thread: "abc", hop: 9, kind: "ask" }), /thread|abc|limit/);
});

test("board: live sessions only; closed, gone and pid-reused entries are not listed; no auto-closed section, no claims", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "chat-board-"));
  process.env.PIX_CHAT_DIR = root; t.after(() => { delete process.env.PIX_CHAT_DIR; });
  const peer = chat.join_({ name: "nd", cwd: "/x", pid: process.pid, session: "s1", at: 0, status: "busy", doing: "rescore" }, () => {}, root);
  t.after(() => peer.close());
  const left = chat.join_({ name: "old-one", cwd: "/o", pid: process.pid, at: 0, status: "idle", doing: "" }, () => {}, root); left.close();
  // news-infra's case: its board entry says gone but its old pid now belongs to a live process.
  mkdirSync(join(root, "news-infra"), { recursive: true });
  writeFileSync(join(root, "news-infra", "me.json"), JSON.stringify({ name: "news-infra", cwd: "/n", pid: process.pid, status: "gone", at: 0 }));
  const me = session(t, "4u", root);
  const r = (await me.run({ action: "board" })).content[0].text;
  assert.match(r, /nd \(s1\) \[busy\] \/x\n\s+doing: rescore/);
  assert.doesNotMatch(r, /old-one|news-infra|Auto-closed|claims/);
  assert.match((await me.run({ action: "board", doing: "triage" })).content[0].text, /4u .*\n\s+doing: triage/, "doing is published from board");
  assert.deepEqual(me.tools.chat.parameters.properties.action.enum.slice(0, 3), ["send", "close", "board"]);
});

test("plugin: send waits and shows the label; the peer's reply ends it; close ends it; old fields are ignored, never an error", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "chat-plugin-"));
  process.env.PIX_CHAT_DIR = root; t.after(() => { delete process.env.PIX_CHAT_DIR; });
  const a = session(t, "alpha", root), b = session(t, "beta", root);
  const out = await a.run({ action: "send", to: "beta", message: "Please restyle the leaderboard. Details follow.", thread: "x1", wait: false, kind: "note", label: "zzz", grant: ["/f"], keep: true, check: "off" });
  assert.match(out.content[0].text, /^Sent to beta\. .*Next check \d\d:\d\d/);
  assert.doesNotMatch(out.content[0].text, /thread/);
  assert.deepEqual(a.waits().map(x => [x.to, x.what]), [["beta", "restyle the leaderboard"]], "wait=false and label are ignored; the label comes from the message");
  assert.match(a.status.get("pix-chat-waits"), /^beta \(restyle the leaderboard\), next check/);
  await until(() => b.got.length);
  assert.equal(b.got[0].m.content, '[chat from "alpha"]\n\nPlease restyle the leaderboard. Details follow.\n\nAnswer with chat send to="alpha" if needed; no reply needed when nothing is open.');
  assert.deepEqual(b.got[0].o, { triggerTurn: true, deliverAs: "steer" });
  assert.equal(b.waits().length, 0, "receiving does not make the receiver wait");
  await b.run({ action: "send", to: "alpha", message: "done" });
  await until(() => !a.waits().length);
  assert.equal(a.waits().length, 0, "the reply ends alpha's wait");
  assert.equal(b.waits().length, 1, "beta's last message is its own: beta waits now");
  assert.match((await b.run({ action: "close", to: "alpha" })).content[0].text, /Stopped waiting on: alpha/);
  assert.equal(b.waits().length, 0);
  assert.match((await b.run({ action: "close", thread: "whatever" })).content[0].text, /close needs to/);
  // brook 11-10 ("cool. do it"): the ignored fields are gone from the schema; calls carrying them still work (above).
  for (const k of ["wait", "kind", "keep", "grant", "label", "check", "thread", "claims"]) assert.ok(!(k in a.tools.chat.parameters.properties), k);
  assert.doesNotMatch(a.tools.chat.description, /thread|FYI|grant|claim|keep/i);
});

test("old waiting.json (thread-keyed waits) loads as one wait per peer", async () => {
  const f = join(mkdtempSync(join(tmpdir(), "chat-old-")), "waiting.json");
  writeFileSync(f, JSON.stringify({ waits: [{ thread: "a", to: "pix", at: 1, live: true }, { thread: "b", to: "pix", at: 5, live: true, what: "new" }], notices: [{ thread: "a", text: "x", at: 0 }] }));
  const w = W.loadWaiting(f);
  assert.deepEqual(w.waits.map(x => [x.to, x.what]), [["pix", "new"]]);
  assert.deepEqual(w.notices, []);
});
