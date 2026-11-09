// @area chat @speed fast
// brook 11-09 20:05: false "X stopped without replying". A wait closes on ANY message from its receiver to me after
// the ask (same thread, a new thread, an FYI); "stopped" fires only when its turn ended and nothing came from it since.
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";
process.env.PIX_HOME = mkdtempSync(join(tmpdir(), "chat-knobs-"));
const W = await createJiti(import.meta.url).import("../plugins/chat/waiting.ts");
const M = 60_000, empty = { waits: [], notices: [] };
const ask = (at = 0) => W.sentNote(empty, { thread: "t", to: "pix", kind: "ask", at }, true);
const busy = (w) => W.tick(w, new Map([["pix", "busy"]]), M);
const idleOut = (w, heard) => W.tick(W.tick(w, new Map([["pix", "idle"]]), 2 * M, heard), new Map([["pix", "idle"]]), 2 * M + W.IDLE_GRACE_MS, heard);

test("same-thread reply closes the wait", () => {
  assert.equal(W.receivedNote(busy(ask()), { thread: "t", from: "pix", kind: "chat", at: 90_000 }).waits.length, 0);
});
test("a reply on a new thread (kind chat, minutes after the ask) closes the wait", () => {
  assert.equal(W.receivedNote(busy(ask()), { thread: "new", from: "pix", kind: "chat", at: 5 * M }).waits.length, 0);
});
test("an FYI on another thread closes the wait", () => {
  assert.equal(W.receivedNote(busy(ask()), { thread: "fyi", from: "pix", kind: "chat", text: "FYI noted", at: 3 * M }).waits.length, 0);
});
test("a message from someone else, or one sent before the ask, does not close it", () => {
  assert.equal(W.receivedNote(ask(10 * M), { thread: "x", from: "bench", kind: "chat", at: 11 * M }).waits.length, 1);
  assert.equal(W.receivedNote(ask(10 * M), { thread: "x", from: "pix", kind: "chat", at: 9 * M }).waits.length, 1);
});
test("a progress reply keeps the row but 'stopped' never fires after it", () => {
  const w = W.receivedProgress(busy(ask()), { thread: "t", from: "pix", text: "Queued, results later.", at: 90_000 });
  const r = idleOut(w);
  assert.equal(W.stoppedText(r), undefined); assert.deepEqual(r.wakes, []); assert.equal(r.waits.length, 1);
});
test("race: a reply written just before idle but not yet received stops 'stopped' (re-checked when it fires)", () => {
  const r = idleOut(busy(ask()), new Map([["pix", 100_000]]));
  assert.equal(W.stoppedText(r), undefined);
});
test("a real stop with no message still fires", () => {
  const w = W.sentNote(empty, { thread: "t", to: "pix", kind: "ask", at: 0, check: { mode: "steps", every: 15 * M, n: 0, next: 15 * M } }, true);
  const r = idleOut(busy(w), new Map([["pix", -5]]));
  assert.equal(W.stoppedText(r), "pix stopped without replying");
  assert.match(r.wakes[0], /pix stopped working without replying/);
});
test("race: inboxHeard reads unread inbox mail (sender -> newest time)", async () => {
  const { mkdirSync, writeFileSync } = await import("node:fs");
  const root = mkdtempSync(join(tmpdir(), "chat-heard-")); mkdirSync(join(root, "4u", "inbox"), { recursive: true });
  writeFileSync(join(root, "4u", "inbox", "a.json"), JSON.stringify({ from: "pix", at: 5, thread: "z" }));
  writeFileSync(join(root, "4u", "inbox", "b.json"), JSON.stringify({ from: "pix", at: 9, thread: "y" }));
  assert.deepEqual([...W.inboxHeard(root, "4u")], [["pix", 9]]);
});
