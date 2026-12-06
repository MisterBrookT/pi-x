// @area 4u @speed commit
// @passes-on-base adds a sleeping 4u entry so forwarding has a real target (brook 12-06: no forwarding to a name nobody holds)
// brook 11-08: 4u becomes "4u", runs in ~/4u (its rules file there), and the memory moves to the hub about-me
// skill with one Save; "for-you" mail still arrives.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";
const jiti = createJiti(import.meta.url);
const store = await jiti.import("../../plugins/foryou/proactive-store.ts");
const mem = await jiti.import("../../plugins/foryou/proactive-memory.ts");
const chat = await jiti.import("../../plugins/chat/chat.ts");
const RULES = "AGENTS" + ".md";

test("4u: name, folder ~/4u, board name 4u", () => {
  assert.equal(store.forYouSession.name, "4u");
  assert.equal(store.forYouFolder("/h"), "/h/4u");
  assert.equal(chat.nameBase("/h/4u", "phi-foryou"), "4u");
});

test("4u keeps 4u's history: the session file moves from the home dir to ~/4u's, cwd rewritten, old file kept", () => {
  const home = mkdtempSync(join(tmpdir(), "4u-home-")), agent = join(home, ".pi", "agent");
  const enc = cwd => join(agent, "sessions", `--${cwd.replace(/^\//, "").replace(/[/:]/g, "-")}--`);
  mkdirSync(enc(home), { recursive: true });
  const f = "2026-10-10T11-34-34-634Z_phi-foryou.jsonl";
  writeFileSync(join(enc(home), f), JSON.stringify({ type: "session", id: "phi-foryou", cwd: home }) + "\n{\"type\":\"message\"}\n");
  assert.equal(store.moveForYouSession(home, agent), enc(join(home, "4u")));
  const moved = readFileSync(join(enc(join(home, "4u")), f), "utf8").split("\n");
  assert.equal(JSON.parse(moved[0]).cwd, join(home, "4u"));
  assert.equal(moved[1], "{\"type\":\"message\"}");
  assert.ok(existsSync(join(enc(home), `${f}.moved-to-4u`)), "old file renamed, not deleted");
  assert.equal(store.moveForYouSession(home, agent), undefined, "runs once");
});

// brook 11-10: memory home and the one-Save move are replaced by the flat about-me files (foryou-memory-flat.test.mjs).

test("chat: the old name for-you forwards to 4u and its waiting mail moves along", () => {
  const root = mkdtempSync(join(tmpdir(), "4u-chat-"));
  const old = chat.join_({ name: "for-you", cwd: "/h", pid: 0, session: "phi-foryou", at: 0, status: "idle", doing: "", claims: [] }, () => {}, root); old.close();
  // brook 12-06: forwarding reaches a session that exists (here 4u, asleep), never a name nobody holds.
  chat.join_({ name: "4u", cwd: "/h", pid: 0, session: "phi-foryou", at: 0, status: "idle", doing: "" }, () => {}, root).close();
  mkdirSync(join(root, "for-you", "inbox"), { recursive: true });
  writeFileSync(join(root, "for-you", "inbox", "1-a.json"), JSON.stringify({ id: "a", from: "phi", text: "hi" }));
  assert.equal(chat.retireName("for-you", "4u", "phi-foryou", root), true);
  assert.equal(chat.find("for-you", root), "4u");
  assert.deepEqual(readdirSync(join(root, "4u", "inbox")), ["1-a.json"]);
  assert.equal(chat.retireName("for-you", "4u", "phi-foryou", root), false, "once");
});
