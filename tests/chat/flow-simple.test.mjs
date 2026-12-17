// @area chat @speed commit
// @passes-on-base brook 12-03 strip wording update (waits drop the quoted message, Mac row = phone strip); the failing-first check is tests/core/flow-mac-phone-strip.test.mjs
// brook 11-10: "one conversation per pair of sessions, like a WeChat chat." brook 12-17: chat is only send and receive.
// The chat tool has send, board and set; no threads, no wait/kind/keep/grant/label, no hop limit. Old fields are not in the schema (11-10) but calls carrying them still work.
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";
process.env.PHI_HOME = mkdtempSync(join(tmpdir(), "chat-simple-home-"));
const jiti = createJiti(import.meta.url);
const chat = await jiti.import("../../plugins/chat/chat.ts");
const { default: registerChat, format } = await jiti.import("../../plugins/chat/index.ts", {});
const until = async (f) => { for (let i = 0; i < 350 && !f(); i++) await new Promise((r) => setTimeout(r, 20)); };

function session(t, name, root) {
  const handlers = {}, tools = {}, status = new Map(), got = [];
  registerChat({ events: { on() {}, emit() {} }, on: (e, f) => { (handlers[e] ??= []).push(f); }, registerTool: (x) => { tools[x.name] = x; }, registerMessageRenderer() {},
    sendMessage: (m, o) => got.push({ m, o }), getSessionName: () => name });
  const ctx = { cwd: `/w/${name}`, hasUI: true, sessionManager: { getSessionId: () => `id-${name}` }, ui: { setStatus: (k, v) => v === undefined ? status.delete(k) : status.set(k, v) } };
  for (const f of handlers.session_start) f({}, ctx);
  t.after(() => { for (const f of handlers.session_shutdown) f({}, ctx); });
  const run = async (p) => (await tools.chat.execute("1", p, undefined, undefined, ctx));
  return { tools, status, got, run };
}

test("delivered format: '[chat from \"phi\"]', the text, one short reply line; no thread anywhere", () => {
  assert.equal(format({ from: "phi", text: "done" }),
    '[chat from "phi"]\n\ndone\n\n(reply: chat send to="phi")');
  assert.doesNotMatch(format({ from: "phi", text: "x", thread: "abc", hop: 9, kind: "ask" }), /thread|abc|limit/);
});

test("board: live sessions only; closed, gone and pid-reused entries are not listed; no auto-closed section, no claims", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "chat-board-"));
  process.env.PHI_CHAT_DIR = root; t.after(() => { delete process.env.PHI_CHAT_DIR; });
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
  assert.deepEqual(me.tools.chat.parameters.properties.action.enum, ["send", "board", "set"]);
});

test("plugin: send delivers as a steer; old fields are ignored, never an error", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "chat-plugin-"));
  process.env.PHI_CHAT_DIR = root; t.after(() => { delete process.env.PHI_CHAT_DIR; });
  const a = session(t, "alpha", root), b = session(t, "beta", root);
  const out = await a.run({ action: "send", to: "beta", message: "Please restyle the leaderboard. Details follow.", thread: "x1", wait: false, kind: "note", label: "zzz", grant: ["/f"], keep: true, check: "off" });
  assert.equal(out.content[0].text, "Sent to beta.");
  assert.doesNotMatch(out.content[0].text, /thread/);
  await until(() => b.got.length);
  assert.equal(b.got[0].m.content, '[chat from "alpha"]\n\nPlease restyle the leaderboard. Details follow.\n\n(reply: chat send to="alpha")');
  assert.deepEqual(b.got[0].o, { triggerTurn: true, deliverAs: "steer" });
  // brook 11-10 ("cool. do it"): the ignored fields are gone from the schema; calls carrying them still work (above).
  for (const k of ["wait", "kind", "keep", "grant", "label", "check", "thread", "claims"]) assert.ok(!(k in a.tools.chat.parameters.properties), k);
  // brook 12-15 (2a): "fyi" is back, as one of the message-shape kinds the sender writes, not a tool field.
  assert.doesNotMatch(a.tools.chat.description, /thread|grant|claim|keep/i);
});
