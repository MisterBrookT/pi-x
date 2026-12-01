// @area chat @group commit
// brook 11-09 (approved for 4u): a false "pix stopped without replying" shows while pix is busy. A session whose
// background jobs or subagents still run counts as busy on the board, not stopped; once they end and it stays idle
// past the grace, the stopped notice comes as before.
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";
const jiti = createJiti(import.meta.url);
const chat = await jiti.import("../../plugins/chat/chat.ts");
const { tick } = await jiti.import("../../plugins/chat/waiting.ts");
const { BACKGROUND_STATE_QUERY, BACKGROUND_CHANGED } = await jiti.import("../../plugins/core/background-state.ts");

function bus() {
  const hs = {};
  return { on: (e, f) => { (hs[e] ??= []).push(f); }, emit: (e, d) => { for (const f of hs[e] ?? []) f(d); } };
}

test("receiver with a running background job or subagent stays busy after its turn; stopped only after they end", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "chat-busy-"));
  process.env.PIX_CHAT_DIR = root; t.after(() => { delete process.env.PIX_CHAT_DIR; });
  const registerChat = await jiti.import("../../plugins/chat/index.ts", { default: true });
  const events = bus();
  let jobs = 0;  // stands in for the background plugin's job registry
  events.on(BACKGROUND_STATE_QUERY, (q) => { q.running += jobs; });
  const handlers = {};
  registerChat({ events, on: (e, f) => { (handlers[e] ??= []).push(f); }, registerTool() {}, registerMessageRenderer() {}, sendMessage() {}, getSessionName: () => "pixb" });
  const ctx = { cwd: "/w/pixb", hasUI: false, sessionManager: { getSessionId: () => "PB1" } };
  for (const f of handlers.session_start) f({}, ctx);
  t.after(() => { for (const f of handlers.session_shutdown) f({}, ctx); });
  const status = () => chat.board(root).find((p) => p.session === "PB1").status;
  const name = chat.board(root).find((p) => p.session === "PB1").name;
  const fire = (e) => { for (const f of handlers[e]) f({}, ctx); };

  fire("agent_start"); jobs = 1; events.emit(BACKGROUND_CHANGED, {}); fire("agent_end");
  assert.equal(status(), "busy", "a running background job keeps it busy");

  // The sender's wait over 10 minutes: no stopped notice while it is busy.
  const t0 = 1_000_000;
  let w = { waits: [{ thread: "T", to: name, kind: "ask", at: t0, live: true, busySeen: true, check: undefined }], notices: [] };
  for (let m = 1; m <= 10; m++) { const r = tick(w, new Map([[name, status()]]), t0 + m * 60_000); w = r; assert.deepEqual(r.wakes, []); }
  assert.ok(!w.waits[0].stopped, "not stopped while the job runs");

  jobs = 0; events.emit(BACKGROUND_CHANGED, {});
  assert.equal(status(), "idle", "job ended: idle");
  w = tick(w, new Map([[name, status()]]), t0 + 11 * 60_000);
  w = tick(w, new Map([[name, status()]]), t0 + 30 * 60_000);
  assert.ok(w.waits[0].stopped, "idle past the grace after the job: stopped, as today");

  // Subagents count too.
  events.emit("subagent:async-started", { id: "r1", sessionId: "PB1" });
  assert.equal(status(), "busy", "a running subagent keeps it busy");
  events.emit("subagent:async-complete", { id: "r1", sessionId: "PB1" });
  assert.equal(status(), "idle");
});

// brook 11-14: "news-infra stopped without replying" four times in a day. news-infra hands the work to a worker and
// ends its turn; after a /reload the worker is known only to the background plugin (adopted, never seen starting).
// Its count of running helpers keeps the board busy, so the waiter stays quiet; idle with nothing running wakes it.
test("a worker known only to the background plugin (after reload) keeps the receiver busy; no stopped wake", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "chat-busy2-"));
  process.env.PIX_CHAT_DIR = root; t.after(() => { delete process.env.PIX_CHAT_DIR; });
  const registerChat = await jiti.import("../../plugins/chat/index.ts", { default: true });
  const events = bus();
  let helpers = 0;
  events.on(BACKGROUND_STATE_QUERY, (q) => { q.subagents = (q.subagents ?? 0) + helpers; });
  const handlers = {};
  registerChat({ events, on: (e, f) => { (handlers[e] ??= []).push(f); }, registerTool() {}, registerMessageRenderer() {}, sendMessage() {}, getSessionName: () => "newsx" });
  const ctx = { cwd: "/w/newsx", hasUI: false, sessionManager: { getSessionId: () => "NX1" } };
  for (const f of handlers.session_start) f({}, ctx);
  t.after(() => { for (const f of handlers.session_shutdown) f({}, ctx); });
  const me = () => chat.board(root).find((p) => p.session === "NX1");
  const fire = (e) => { for (const f of handlers[e]) f({}, ctx); };
  helpers = 1;
  fire("agent_start"); fire("agent_end");
  assert.equal(me().status, "busy", "a running worker keeps it busy");
  const t0 = 1_000_000;
  let w = { waits: [{ to: me().name, at: t0, live: true, busySeen: true }], notices: [] };
  for (let m = 1; m <= 10; m++) { w = tick(w, new Map([[me().name, me().status]]), t0 + m * 60_000); assert.deepEqual(w.wakes, [], `minute ${m}`); }
  helpers = 0; events.emit(BACKGROUND_CHANGED, {});
  assert.equal(me().status, "idle");
  w = tick(w, new Map([[me().name, me().status]]), t0 + 11 * 60_000);
  w = tick(w, new Map([[me().name, me().status]]), t0 + 13 * 60_000);
  assert.equal(w.wakes.length, 1, "truly idle with nothing running: one wake");
});
