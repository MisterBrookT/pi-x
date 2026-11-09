// @area 4u @speed fast
// brook 11-08: 4u becomes "4u", runs in ~/4u (its rules file there), and the memory moves to the hub about-me
// skill with one Save; "for-you" mail still arrives.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";
const jiti = createJiti(import.meta.url);
const store = await jiti.import("../plugins/foryou/proactive-store.ts");
const mem = await jiti.import("../plugins/foryou/proactive-memory.ts");
const props = await jiti.import("../plugins/foryou/memory-proposals.ts");
const chat = await jiti.import("../plugins/chat/chat.ts");
const RULES = "AGENTS" + ".md";

test("4u: name, folder ~/4u, board name 4u", () => {
  assert.equal(store.forYouSession.name, "4u");
  assert.equal(store.forYouFolder("/h"), "/h/4u");
  assert.equal(chat.nameBase("/h/4u", "pix-foryou"), "4u");
});

test("4u keeps 4u's history: the session file moves from the home dir to ~/4u's, cwd rewritten, old file kept", () => {
  const home = mkdtempSync(join(tmpdir(), "4u-home-")), agent = join(home, ".pi", "agent");
  const enc = cwd => join(agent, "sessions", `--${cwd.replace(/^\//, "").replace(/[/:]/g, "-")}--`);
  mkdirSync(enc(home), { recursive: true });
  const f = "2026-10-10T11-34-34-634Z_pix-foryou.jsonl";
  writeFileSync(join(enc(home), f), JSON.stringify({ type: "session", id: "pix-foryou", cwd: home }) + "\n{\"type\":\"message\"}\n");
  assert.equal(store.moveForYouSession(home, agent), enc(join(home, "4u")));
  const moved = readFileSync(join(enc(join(home, "4u")), f), "utf8").split("\n");
  assert.equal(JSON.parse(moved[0]).cwd, join(home, "4u"));
  assert.equal(moved[1], "{\"type\":\"message\"}");
  assert.ok(existsSync(join(enc(home), `${f}.moved-to-4u`)), "old file renamed, not deleted");
  assert.equal(store.moveForYouSession(home, agent), undefined, "runs once");
});

test("memory home: the real folder reads the hub about-me copy once it exists, else the old folder; tests keep <dir>/memory", () => {
  const home = mkdtempSync(join(tmpdir(), "4u-mem-")), dir = join(home, ".pix", "proactive");
  mkdirSync(join(dir, "memory"), { recursive: true }); writeFileSync(join(dir, "memory", "foryou.md"), "# r\n");
  assert.deepEqual(mem.memoryHome(dir, home), { root: join(dir, "memory"), foryou: join(dir, "memory", "foryou.md") }, "before Save: old folder");
  const hub = join(home, "workspace/hub/skills/about-me/private/memory");
  mkdirSync(hub, { recursive: true }); writeFileSync(join(hub, "index.md"), "# m\n");
  mkdirSync(join(home, "4u")); writeFileSync(join(home, "4u", RULES), "# r\n");
  assert.deepEqual(mem.memoryHome(dir, home), { root: hub, foryou: join(home, "4u", RULES) }, "after Save");
  assert.equal(mem.memoryHome("/tmp/x", home).root, "/tmp/x/memory");
});

test("memory move: lands only on brook's Save, after the rule-file proposals; copies index, people and rules, then removes the old folder", () => {
  const d = mkdtempSync(join(tmpdir(), "4u-move-")), from = join(d, "memory"), to = join(d, "hub"), rules = join(d, "4u", RULES);
  mkdirSync(join(from, "people"), { recursive: true }); mkdirSync(join(from, "lines"));
  writeFileSync(join(from, "index.md"), "# idx\n- brook\n"); writeFileSync(join(from, "foryou.md"), "# rules\n- be brief\n");
  writeFileSync(join(from, "people", "Oak.md"), "# Oak\n"); writeFileSync(join(from, "lines", "pix.md"), "# pix\n");
  const gate = props.proposeMemory(d, { by: "pix", change: { type: "file-write", path: join(d, "x", RULES), text: "x", tool: "write" } });
  const p = props.proposeMemory(d, { by: "pix", change: { type: "memory-move", from, to, rules } });
  assert.ok(existsSync(from), "nothing moves before Save");
  const early = props.approveProposal(d, p.id);
  assert.equal(early.ok, false); assert.match(early.note, new RegExp(gate.id));
  props.rejectProposal(d, gate.id);
  const r = props.approveProposal(d, p.id);
  assert.equal(r.ok, true);
  assert.equal(readFileSync(join(to, "index.md"), "utf8"), "# idx\n- brook\n");
  assert.deepEqual(readdirSync(join(to, "people")), ["Oak.md"]);
  assert.equal(readFileSync(rules, "utf8"), "# rules\n- be brief\n");
  assert.ok(!existsSync(from), "old folder removed");
  assert.ok(!existsSync(join(to, "lines")), "line cards are not moved");
});

test("chat: the old name for-you forwards to 4u and its waiting mail moves along", () => {
  const root = mkdtempSync(join(tmpdir(), "4u-chat-"));
  const old = chat.join_({ name: "for-you", cwd: "/h", pid: 0, session: "pix-foryou", at: 0, status: "idle", doing: "", claims: [] }, () => {}, root); old.close();
  mkdirSync(join(root, "for-you", "inbox"), { recursive: true });
  writeFileSync(join(root, "for-you", "inbox", "1-a.json"), JSON.stringify({ id: "a", from: "pix", text: "hi" }));
  assert.equal(chat.retireName("for-you", "4u", "pix-foryou", root), true);
  assert.equal(chat.find("for-you", root), "4u");
  assert.deepEqual(readdirSync(join(root, "4u", "inbox")), ["1-a.json"]);
  assert.equal(chat.retireName("for-you", "4u", "pix-foryou", root), false, "once");
});
