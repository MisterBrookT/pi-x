// @area chat @speed commit
// brook 12-17: "chat is only send and receive. Delete chat waiting entirely." (decided, ~/.phi/workers/chat-plain.md)
// A real Pi session: sending writes no wait file and opens no background wait or check; a received message still
// arrives as a phi-chat message and starts a turn; the chat tool's actions are exactly send, board, set.
import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";
import { piSession, say, call } from "../helpers/pi-session.mjs";

process.env.PHI_HOME = mkdtempSync(join(tmpdir(), "chat-plain-home-"));
const root = mkdtempSync(join(tmpdir(), "chat-plain-"));
process.env.PHI_CHAT_DIR = root;
const jiti = createJiti(import.meta.url);
const chat = await jiti.import("../../plugins/chat/chat.ts");
const { default: registerChat } = await jiti.import("../../plugins/chat/index.ts");
const { backgroundState } = await jiti.import("../../plugins/core/background-state.ts");

test("chat is send and receive: no wait, no check; a message still wakes the session; actions are send, board, set", async (t) => {
  let api;
  const peerGot = [];
  const peer = chat.join_({ name: "peer-x", cwd: "/w/peer", pid: process.pid, session: "PX", at: Date.now(), status: "busy", doing: "" }, (n) => peerGot.push(n), root);
  t.after(() => peer.close());
  const h = await piSession(t, async ({ index }) => index === 0 ? call("chat", { action: "send", to: "peer-x", message: "ask: ok?" }) : say("ok"),
    { extensions: [registerChat, (pi) => { api = pi; }], tools: ["chat"] });

  const tool = h.session.getToolDefinition?.("chat") ?? h.session.getAllTools().find((x) => x.name === "chat");
  assert.deepEqual(tool.parameters.properties.action.enum, ["send", "board", "set"]);
  assert.ok(!("checkMinutes" in tool.parameters.properties));

  await h.session.prompt("tell peer-x");
  await h.until(() => h.settledCount() > 0);
  for (let i = 0; i < 200 && !peerGot.length; i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(peerGot.length, 1, "delivered to the peer");
  const me = chat.board(root).find((p) => p.cwd === h.dir)?.name;
  assert.ok(me, "the session is on the board");
  const result = h.session.messages.find((m) => m.role === "toolResult" && m.toolName === "chat");
  assert.equal(result.content[0].text, "Sent to peer-x.");
  assert.deepEqual(readdirSync(join(root, me.replaceAll("/", "+"))).filter((f) => /wait/i.test(f)), [], "no wait file");
  assert.ok(!existsSync(join(root, me, "waiting.json")));
  const bg = backgroundState(api);
  assert.equal(bg.waits ?? 0, 0, "a sent message is not background work");
  assert.equal(bg.nextLook, undefined, "no check scheduled");

  const before = h.requests.length;
  chat.send("peer-x", me, "done: yes", root);
  await h.until(() => h.requests.length > before);
  const last = h.requests.at(-1).messages;
  assert.ok(last.some((m) => JSON.stringify(m.content).includes('[chat from \\"peer-x\\"]')), "the reply arrives and starts a turn");
  assert.ok(!h.session.messages.some((m) => m.customType === "phi-chat-check"), "no check message");
});
