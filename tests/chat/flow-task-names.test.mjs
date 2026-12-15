// @area chat @speed pr
// brook 12-15 (coordination review 2g): "A session started for a task gets the task name from the brief's `name:` line
// (or `pi --name <task-name>`), never the folder + number and never the prompt's first words. Subagents:
// `<parent>/<task-name>` on the board (e.g. `tools/kaji-quota`). The board refuses a name over 24 chars or one taken
// from a prompt (starts with "do-the-task", "you-are", "read-")."
// Also 2a/2b: one message shape in the chat tool's description; the delivered footer is `(reply: chat send to="x")`.
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";
const jiti = createJiti(import.meta.url);
const chat = await jiti.import("../../plugins/chat/chat.ts");
const { deriveChildSessionName } = await import("../../node_modules/pi-subagents/src/shared/child-session-name.js");
const { taskSessionName } = await jiti.import("../../plugins/subagents/child.ts");
// brook 12-15: pi-subagents is the npm package (no patch); Phi's child plugin renames the child (plugins/subagents/child.ts).
const childName = (input) => { const n = deriveChildSessionName(input); return taskSessionName(n) ?? n; };

test("task names: the brief's name: line wins; short names stay; long or prompt-like ones become a short slug", () => {
  assert.equal(chat.boardName("name: kaji-quota\ntask: fix the quota"), "kaji-quota");
  assert.equal(chat.boardName("news-infra"), "news-infra");
  assert.equal(chat.boardName("phi-personal-3"), "phi-personal-3", "a folder name stays (not a prompt)");
  for (const raw of ["You are the env worker for the ML kit", "Do the task in ~/.phi/workers/x.md", "Read ~/.phi/workers/coordination-review.md sections 2a-2g",
    "worker-you-are-the-audit-worker-for-the-", "Polish the kaji multi account usage display please"]) {
    const n = chat.boardName(raw);
    assert.ok(n.length <= 24, `${raw} -> ${n} is at most ${24}`);
    assert.equal(chat.nameProblem(n), undefined, `${raw} -> ${n} does not read like a prompt`);
    assert.doesNotMatch(n, /-$/, "cut at a word boundary");
  }
  assert.equal(chat.boardName("You are the env worker for the ML kit"), "env-ml-kit");
  assert.equal(chat.boardName("Polish the kaji multi account usage display please"), "polish-the-kaji-multi", "a long plain name is cut at a word boundary");
  assert.match(chat.nameProblem("read-the-brief"), /prompt/);
  assert.match(chat.nameProblem("a-really-long-session-name-here"), /24/);
});

test("subagents: '<parent>/<task-name>' from pi-subagents' '<agent>: <task>' session name, never the prompt's first words", () => {
  assert.equal(chat.boardName("worker: name: kaji-quota\ntask: x", "tools"), "tools/kaji-quota");
  assert.equal(chat.boardName("worker: fix kaji quota", "tools"), "tools/fix-kaji-quota");
  assert.equal(chat.boardName("worker: You are the env worker for the ML kit", "tools"), "tools/env-ml-kit");
  // pi-subagents names the child from the brief's name: line, not its first 60 chars.
  assert.equal(childName({ agent: "worker", task: "name: coord-prompts\ntask: apply the review and a long tail of words here" }), "worker: coord-prompts");
  assert.equal(childName({ agent: "worker", task: "fix it" }), "worker: fix it");
});

// One fake Pi with a real session name (as in flow-names-send).
async function session(root, t, { cwd, sid, name, parent }) {
  process.env.PHI_CHAT_DIR = root;
  if (parent) process.env.PI_SUBAGENT_PARENT_SESSION = parent; else delete process.env.PI_SUBAGENT_PARENT_SESSION;
  const registerChat = await jiti.import("../../plugins/chat/index.ts", { default: true });
  const h = {}, tools = {}, s = { name };
  const pi = { events: { on() {}, emit() {} }, on: (e, f) => { (h[e] ??= []).push(f); }, registerTool: (x) => { tools[x.name] = x; }, registerMessageRenderer() {}, sendMessage() {}, registerCommand() {},
    getSessionName: () => s.name, setSessionName: (n) => { s.name = n; for (const f of h.session_info_changed ?? []) f({ name: n }, ctx); } };
  const ctx = { cwd, hasUI: false, sessionManager: { getSessionId: () => sid }, ui: {} };
  registerChat(pi);
  const start = () => { for (const f of h.session_start) f({}, ctx); };
  const stop = () => { for (const f of h.session_shutdown) f({}, ctx); };
  t.after(() => { stop(); delete process.env.PHI_CHAT_DIR; delete process.env.PI_SUBAGENT_PARENT_SESSION; });
  return { s, pi, start, stop, tools };
}
const names = (root) => chat.board(root).map((p) => p.name).sort();

test("a subagent joins as '<parent>/<task-name>' and mail reaches it", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "chat-task-"));
  const lead = await session(root, t, { cwd: "/w/phi-personal", sid: "LEAD", name: "tools" });
  lead.start();
  const w = await session(root, t, { cwd: "/w/phi-personal", sid: "W1", name: undefined, parent: "LEAD" });
  w.start();
  assert.deepEqual(names(root), ["tools", "tools/worker"], "before pi-subagents names it: <parent>/<role>, not phi-personal");
  w.pi.setSessionName("worker: You are the env worker for the ML kit");
  assert.deepEqual(names(root), ["tools", "tools/env-ml-kit"]);
  const got = [];
  chat.join_({ name: "x", cwd: "/", pid: process.pid, at: 0 }, () => {}, root);
  const n = chat.send("x", "tools/env-ml-kit", "fyi: hi", root);
  assert.ok(n.id);
  assert.equal(chat.find("tools/env", root, "x"), "tools/env-ml-kit", "a prefix finds it");
  assert.ok(chat.activeBoard(root).every((p) => !p.name.includes("/")), "subagents are a count under the lead, not rows");
  void got;
});

test("a top-level /name over 24 chars or prompt-like is shortened, with a note", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "chat-task2-"));
  const a = await session(root, t, { cwd: "/w/mango", sid: "S1", name: undefined });
  a.start();
  const r = await a.tools.chat.execute("1", { action: "board", name: "You are the worker for the kaji quota fix" });
  assert.match(r.content[0].text, /Renamed "mango" to "kaji-quota-fix" \("You are the worker for the kaji quota fix" is over 24 characters/);
  assert.deepEqual(names(root), ["kaji-quota-fix"]);
});

test("one message shape in the chat tool description; the footer is (reply: chat send to=…)", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "chat-shape-"));
  const a = await session(root, t, { cwd: "/w/mango", sid: "S1", name: undefined });
  const d = a.tools.chat.description;
  assert.match(d, /`<kind>: <one line>` \(kind = done \| ask \| blocked \| fyi \| decision\), then at most 5 short lines/);
  assert.match(d, /goes in a file and you send the path/);
  assert.match(d, /An ask names one question and your recommended answer/);
  assert.match(d, /A correction starts `fix to <time>:`/);
  const { format } = await jiti.import("../../plugins/chat/index.ts");
  assert.equal(format({ from: "tools", text: "done: x" }), '[chat from "tools"]\n\ndone: x\n\n(reply: chat send to="tools")');
});
