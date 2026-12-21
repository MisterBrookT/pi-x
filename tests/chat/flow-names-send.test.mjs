// @area chat @speed pr
// brook 12-06: "Board names drift from session names (4u and learn show as 'me', 'me-3'). The board
// name always equals the session's own name, one source of truth. /name haha shows on the board right away, and a
// restart or reload keeps it." And: "chat send to a name with no live session must fail loudly ... queue only for a
// session that exists but is idle or asleep, and say so. Old-name forwarding goes only to the renamed live session,
// never to a finished worker."
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";
const jiti = createJiti(import.meta.url);
const chat = await jiti.import("../../plugins/chat/chat.ts");
const peer = (name, extra = {}) => ({ name, cwd: "/x", pid: process.pid, at: 0, status: "idle", doing: "", ...extra });

// One fake Pi with a real session name; returns its handlers and the chat tool.
const { hostEvents } = await import("../helpers/host-events.mjs");
async function session(root, t, { cwd, sid, name }) {
  process.env.PHI_CHAT_DIR = root;
  const registerChat = await jiti.import("../../plugins/chat/index.ts", { default: true });
  const h = {}, tools = {}, s = { name };
  const pi = { events: hostEvents(), on: (e, f) => { (h[e] ??= []).push(f); }, registerTool: (x) => { tools[x.name] = x; }, registerMessageRenderer() {}, sendMessage() {}, registerCommand() {},
    getSessionName: () => s.name, setSessionName: (n) => { s.name = n; for (const f of h.session_info_changed ?? []) f({ name: n }, ctx); } };
  const ctx = { cwd, hasUI: false, sessionManager: { getSessionId: () => sid }, ui: {} };
  registerChat(pi);
  const start = () => { for (const f of h.session_start) f({}, ctx); };
  const stop = (reason) => { for (const f of h.session_shutdown) f({ reason }, ctx); };
  t.after(() => { stop(); delete process.env.PHI_CHAT_DIR; });
  const call = async (p) => (await tools.chat.execute("1", p)).content[0].text;
  return { s, pi, start, stop, call };
}
const names = (root) => chat.board(root).map((p) => p.name);

test("the board name is the session name: /name shows at once and survives a restart", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "chat-own-"));
  const a = await session(root, t, { cwd: "/w/mango", sid: "S1", name: undefined });
  a.start();
  assert.deepEqual(names(root), ["mango"]);
  assert.equal(a.s.name, "mango", "a session without a name gets the board name as its name");
  a.pi.setSessionName("haha");
  assert.deepEqual(names(root), ["haha"], "/name haha is on the board right away");
  a.stop();
  a.start();
  a.stop("reload");
  assert.deepEqual(names(root), ["haha"], "a reload keeps the live board entry");
  // brook 12-21 (root-causes): a release flip restarts the process (remote-autoreload ctx.shutdown() then execve); with
  // PHI_RESTARTING=1 set before it, the board keeps the entry instead of showing the session gone for ~40 s.
  a.start();
  process.env.PHI_RESTARTING = "1";
  try { a.stop("quit"); } finally { delete process.env.PHI_RESTARTING; }
  assert.deepEqual(names(root), ["haha"], "a process restart keeps the live board entry");
  a.start();
  assert.deepEqual(names(root), ["haha"], "rejoining after reload keeps the same board entry");
  a.stop();
  a.start();
  assert.deepEqual(names(root), ["haha"], "a restart keeps it");
  const b = await session(root, t, { cwd: "/w/mango", sid: "S2", name: "news-infra" });
  b.start();
  assert.deepEqual(names(root), ["haha", "news-infra"], "a named session joins under its own name, not the folder");
});

test("send: an unknown name fails with similar live names", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "chat-send-"));
  chat.join_(peer("phi", { session: "P" }), () => {}, root);
  chat.join_(peer("phi-ui", { session: "U", pid: 0 }), () => {}, root).close();
  const a = await session(root, t, { cwd: "/w/kaji", sid: "K", name: "kaji" });
  a.start();
  const r = await a.call({ action: "send", to: "4uu", message: "hi" });
  assert.match(r, /No live session named "4uu"/);
  const p = await a.call({ action: "send", to: "phx", message: "hi" });
  assert.match(p, /No live session named "phx".*similar names: phi\b/);
  assert.match(await a.call({ action: "send", to: "phi", message: "now" }), /^Sent to phi\.$/);
});

test("old names forward only to the renamed live session, never to a finished worker", () => {
  const root = mkdtempSync(join(tmpdir(), "chat-fwd-"));
  // "old" became a worker's name, and that worker has finished.
  chat.join_(peer("old", { session: "W" }), () => {}, root).rename("worker-rename-old").close();
  chat.join_(peer("phi", { session: "P" }), () => {}, root);
  const f = chat.find("old", root, "kaji");
  assert.equal(typeof f, "object", "a finished worker is not a target");
  assert.match(f.error, /No live session named "old".*phi/);
  // A live rename keeps forwarding.
  chat.join_(peer("mango-1", { session: "M" }), () => {}, root).rename("news-infra");
  assert.equal(chat.find("mango-1", root, "kaji"), "news-infra");
  // A session renamed away and now live under its new name: the old entry points at it via its session id.
  chat.join_(peer("old-4u", { session: "F", pid: 0 }), () => {}, root).close();
  chat.join_(peer("4u", { session: "F" }), () => {}, root);
  assert.equal(chat.find("old-4u", root, "kaji"), "4u");
});

// brook 12-11: "chat send to a session that is not running must fail loudly." A closed session never reads it, so a
// plain send is an error: nothing is written. queue:true leaves it in the inbox; wake:true leaves it and starts the
// session (alert.ts start code).
test("send to a session that is not running: error by default, queue:true inboxes it, wake:true starts it", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "chat-asleep-"));
  process.env.PHI_HOME = mkdtempSync(join(tmpdir(), "chat-asleep-home-"));
  chat.join_(peer("phi-ui", { session: "U", pid: 0, cwd: "/w/phi-ui" }), () => {}, root).close();
  chat.join_(peer("old", { session: "O", pid: 0, cwd: "/w/old" }), () => {}, root).close();
  const { wakeDeps } = await jiti.import("../../plugins/chat/index.ts");
  const starts = []; wakeDeps.launch = async (cwd, s) => { starts.push([cwd, s]); };
  t.after(() => { delete wakeDeps.launch; });
  const a = await session(root, t, { cwd: "/w/kaji", sid: "K", name: "kaji" });
  a.start();
  const inbox = (n) => { try { return readdirSync(join(root, n, "inbox")).length; } catch { return 0; } };

  await assert.rejects(a.call({ action: "send", to: "phi-ui", message: "hi" }), /"phi-ui" is not running; nobody will read this until it is restarted\. Resend with queue:true .* or wake:true/);
  assert.equal(inbox("phi-ui"), 0, "nothing written");

  assert.match(await a.call({ action: "send", to: "phi-ui", message: "later", queue: true }), /Queued in phi-ui's inbox.*only when restarted\.$/);
  assert.equal(inbox("phi-ui"), 1);
  assert.deepEqual(starts, []);

  assert.match(await a.call({ action: "send", to: "old", message: "wake up", wake: true }), /Sent to old\..*starting it now/);
  assert.equal(inbox("old"), 1);
  assert.deepEqual(starts, [["/w/old", "O"]], "started in its folder on its own session");
});
