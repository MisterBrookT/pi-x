// @area chat @speed commit
// brook 11-09 20:05: false "X stopped without replying". A wait closes on ANY message from its receiver to me after
// the ask (same thread, a new thread, an FYI); "stopped" fires only when its turn ended and nothing came from it since.
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";
process.env.PIX_HOME = mkdtempSync(join(tmpdir(), "chat-knobs-"));
const W = await createJiti(import.meta.url).import("../../plugins/chat/waiting.ts");
const M = 60_000, empty = { waits: [], notices: [] };
const ask = (at = 0) => W.sentNote(empty, { to: "pix", at }, true);
const busy = (w) => W.tick(w, new Map([["pix", "busy"]]), M);
const idleOut = (w, heard) => W.tick(W.tick(w, new Map([["pix", "idle"]]), 2 * M, heard), new Map([["pix", "idle"]]), 2 * M + W.IDLE_GRACE_MS, heard);

// brook 11-10: one conversation per pair; any message from the peer ends the wait.
test("a reply from the peer closes the wait", () => {
  assert.equal(W.receivedNote(busy(ask()), { from: "pix" }).waits.length, 0);
});
test("a message from someone else does not close it", () => {
  assert.equal(W.receivedNote(ask(10 * M), { from: "bench" }).waits.length, 1);
});
test("race: a reply written just before idle but not yet received stops 'stopped' (re-checked when it fires)", () => {
  const r = idleOut(busy(ask()), new Map([["pix", 100_000]]));
  assert.equal(W.stoppedText(r), undefined);
});
test("a real stop with no message still fires", () => {
  const r = idleOut(busy(ask()), new Map([["pix", -5]]));
  assert.equal(W.stoppedText(r), "pix stopped without replying");
  assert.match(r.wakes[0], /pix stopped working without replying/);
});
test("race: inboxHeard reads unread inbox mail (sender -> newest time)", async () => {
  const { mkdirSync, writeFileSync } = await import("node:fs");
  const root = mkdtempSync(join(tmpdir(), "chat-heard-")); mkdirSync(join(root, "4u", "inbox"), { recursive: true });
  writeFileSync(join(root, "4u", "inbox", "a.json"), JSON.stringify({ from: "pix", at: 5 }));
  writeFileSync(join(root, "4u", "inbox", "b.json"), JSON.stringify({ from: "pix", at: 9 }));
  assert.deepEqual([...W.inboxHeard(root, "4u")], [["pix", 9]]);
});
