// @area chat @speed pr
// brook 11-09 (approved for 4u): a session whose background jobs or subagents still run counts as busy on the board.
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";
const jiti = createJiti(import.meta.url);
const chat = await jiti.import("../../plugins/chat/chat.ts");
const { BACKGROUND_STATE_QUERY, BACKGROUND_CHANGED } = await jiti.import("../../plugins/core/background-state.ts");

function bus() {
  const hs = {};
  return { on: (e, f) => { (hs[e] ??= []).push(f); }, emit: (e, d) => { for (const f of hs[e] ?? []) f(d); } };
}

test("a session with a running background job or subagent stays busy after its turn; idle once they end", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "chat-busy-"));
  process.env.PHI_CHAT_DIR = root; t.after(() => { delete process.env.PHI_CHAT_DIR; });
  const registerChat = await jiti.import("../../plugins/chat/index.ts", { default: true });
  const events = bus();
  let jobs = 0;  // stands in for the background plugin's job registry
  events.on(BACKGROUND_STATE_QUERY, (q) => { q.running += jobs; });
  const handlers = {};
  registerChat({ events, on: (e, f) => { (handlers[e] ??= []).push(f); }, registerTool() {}, registerMessageRenderer() {}, sendMessage() {}, getSessionName: () => "phib" });
  const ctx = { cwd: "/w/phib", hasUI: false, sessionManager: { getSessionId: () => "PB1" } };
  for (const f of handlers.session_start) f({}, ctx);
  t.after(() => { for (const f of handlers.session_shutdown) f({}, ctx); });
  const status = () => chat.board(root).find((p) => p.session === "PB1").status;
  const name = chat.board(root).find((p) => p.session === "PB1").name;
  const fire = (e) => { for (const f of handlers[e]) f({}, ctx); };

  fire("agent_start"); jobs = 1; events.emit(BACKGROUND_CHANGED, {}); fire("agent_end");
  assert.equal(status(), "busy", "a running background job keeps it busy");

  jobs = 0; events.emit(BACKGROUND_CHANGED, {});
  assert.equal(status(), "idle", "job ended: idle");
  // Subagents count too.
  events.emit("subagent:async-started", { id: "r1", sessionId: "PB1" });
  assert.equal(status(), "busy", "a running subagent keeps it busy");
  events.emit("subagent:async-complete", { id: "r1", sessionId: "PB1" });
  assert.equal(status(), "idle");
});

// brook 11-14: after a /reload a worker is known only to the background plugin (adopted, never seen starting).
// Its count of running helpers keeps the board busy.
test("a worker known only to the background plugin (after reload) keeps the session busy", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "chat-busy2-"));
  process.env.PHI_CHAT_DIR = root; t.after(() => { delete process.env.PHI_CHAT_DIR; });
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
  helpers = 0; events.emit(BACKGROUND_CHANGED, {});
  assert.equal(me().status, "idle");
});
