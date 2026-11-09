// @area 4u @speed fast
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";
const jiti = createJiti(import.meta.url);
const mem = await jiti.import("../plugins/foryou/proactive-memory.ts");
const forYou = (await jiti.import("../plugins/foryou/index.ts")).default;

function fixture() {
  const d = mkdtempSync(join(tmpdir(), "mem-"));
  mkdirSync(join(d, "memory", "lines"), { recursive: true });
  mkdirSync(join(d, "memory", "people"), { recursive: true });
  writeFileSync(join(d, "memory", "index.md"), "# Proactive memory\n\n## About me\n- brook is a PhD student\n");
  writeFileSync(join(d, "memory", "lines", "kestrel-launch.md"), "# Kestrel launch\n- Oak wants charts named Kestrel\n");
  writeFileSync(join(d, "memory", "lines", "phd.md"), "# PhD\n- AAAI rebuttal due Nov 3\n");
  writeFileSync(join(d, "memory", "people", "Oak.md"), "# Oak\n- runs the Kestrel launch\n");
  writeFileSync(join(d, "memory", "people", "萧然.md"), "# 萧然\n- lab mentor\n");
  writeFileSync(join(d, "lines.json"), JSON.stringify([
    { id: "kestrel-launch", name: "Kestrel launch", state: "", updated: "", owner: { id: "S-KESTREL", name: "mango", status: "", at: "" } },
    { id: "phd", name: "PhD", state: "", updated: "" },
  ]));
  return d;
}

test("no line cards (brook 11-08): lines/<id> is not a card name; a line session reads only about brook (its folder's AGENTS.md carries the line's rules)", () => {
  assert.equal(mem.cardName("lines/kestrel-launch"), undefined);
  assert.equal(mem.cardName("people/Oak"), "people/Oak");
  const text = mem.lineMemory(fixture(), "kestrel-launch");
  assert.match(text, /brook is a PhD student/);
  assert.doesNotMatch(text, /Oak wants charts named Kestrel|AAAI rebuttal/, "old line cards are not read");
});

test("a line's folder is where its new sessions start; without one, its project", async () => {
  const { routeFor } = await jiti.import("../plugins/foryou/proactive-store.ts");
  const { lineFolder } = await jiti.import("../plugins/foryou/proactive-lines.ts");
  assert.equal(lineFolder({ folder: "~/workspace/mango", project: "~/workspace/mango/newsapp" }), "~/workspace/mango");
  assert.equal(lineFolder({ project: "~/x" }), "~/x");
  const d = fixture();
  writeFileSync(join(d, "lines.json"), JSON.stringify([{ id: "kestrel-launch", name: "Kestrel launch", state: "", updated: "", folder: "~/workspace/mango" }]));
  const r = routeFor({ id: "abc", title: "t", line: "kestrel-launch", project: "~/workspace/mango/newsapp" }, [], "new", undefined, "/H", d);
  assert.equal(r.cwd, "/H/workspace/mango");
});

async function session(d, sessionId) {
  const tools = new Map(), handlers = new Map(); let active = ["read"];
  const pi = {
    registerTool: t => tools.set(t.name, t), registerCommand() {}, registerShortcut() {}, registerMessageRenderer() {},
    on: (e, f) => handlers.set(e, [...(handlers.get(e) ?? []), f]), events: { on() { return () => {}; }, emit() {} },
    getActiveTools: () => active, setActiveTools: a => { active = a; }, sendMessage() {}, appendEntry() {},
  };
  forYou(pi, { dir: d, sessions: async () => [], badge() {}, summarize: async () => {} });
  const ctx = { sessionManager: { getSessionId: () => sessionId }, mode: "print", cwd: d, ui: {} };
  let prompt;
  for (const f of handlers.get("before_agent_start") ?? []) { const r = await f({ systemPrompt: "BASE" }, ctx); if (r?.systemPrompt) prompt = r.systemPrompt; }
  return { tools, active: () => active, prompt, ctx };
}

test("the owner session of a line gets the shared memory and can propose to it; saved under its name only after brook's Save", async () => {
  const d = fixture();
  const s = await session(d, "S-KESTREL");
  assert.ok(s.active().includes("memory"), "memory tool on for a line owner");
  assert.match(s.prompt, /Shared memory \(line "Kestrel launch", id kestrel-launch\)/);
  assert.match((await s.tools.get("job").execute("x", { action: "list" }, undefined, undefined, s.ctx)).content[0].text, /brook is a PhD student/, "brook 11-09: memory is read with job list");
  assert.match(s.prompt, /Its rules live in AGENTS\.md in its folder/);
  const old = await s.tools.get("memory").execute("x", { card: "lines/kestrel-launch", add: ["x"] }, undefined, undefined, s.ctx);
  assert.match(old.content[0].text, /Nothing proposed.*AGENTS\.md in the line's folder/, "no lines/ option");
  const r = await s.tools.get("memory").execute("x", { card: "people/Oak", add: ["First live trade on Monday"] }, undefined, undefined, s.ctx);
  assert.match(r.content[0].text, /^Proposed \(id \w+\); not saved/);
  assert.doesNotMatch(readFileSync(join(d, "memory", "people", "Oak.md"), "utf8"), /First live trade/, "not written before approval");
  const { listProposals, approveProposal } = await jiti.import("../plugins/foryou/memory-proposals.ts");
  approveProposal(d, listProposals(d)[0].id);
  assert.match(readFileSync(join(d, "memory", "people", "Oak.md"), "utf8"), /First live trade on Monday \(from mango\)/);
  const bad = await s.tools.get("memory").execute("x", { card: "foryou", add: ["x"] }, undefined, undefined, s.ctx);
  assert.match(bad.content[0].text, /Nothing proposed/, "a line session cannot edit 4u's own rules");
});

test("a session that owns no line is untouched: no memory tool, no injected memory", async () => {
  const s = await session(fixture(), "S-OTHER");
  assert.ok(!s.active().includes("memory"));
  assert.equal(s.prompt, undefined);
});

test("a line owner session edits its own jobs' posts with the job tool, not other lines' jobs", async () => {
  const d = fixture();
  writeFileSync(join(d, "inbox.jsonl"), [
    { id: "k1", at: new Date().toISOString(), title: "Ask 赵敏56 for V4", why: "w", source: "Feishu", status: "onit", line: "kestrel-launch", refs: [] },
    { id: "p1", at: new Date().toISOString(), title: "Rebuttal", why: "w", source: "WeChat", status: "onit", line: "phd", refs: [] },
  ].map(x => JSON.stringify(x)).join("\n") + "\n");
  const s = await session(d, "S-KESTREL");
  assert.ok(s.active().includes("job"));
  const r = await s.tools.get("job").execute("x", { id: "k1", action: "next", text: "Draft ready", button: "Send to 赵敏56", draft: "赵敏56，V4 的 checkpoint 能发我吗？" }, undefined, undefined, s.ctx);
  assert.match(r.content[0].text, /Updated k1/);
  const { forYouView } = await jiti.import("../plugins/foryou/proactive-store.ts");
  const k1 = forYouView(d).pending.find(i => i.id === "k1");
  assert.equal(k1.button, "Send to 赵敏56");
  assert.equal(k1.latest.text, "赵敏56，V4 的 checkpoint 能发我吗？");
  const no = await s.tools.get("job").execute("x", { id: "p1", action: "note", text: "x" }, undefined, undefined, s.ctx);
  assert.match(no.content[0].text, /another line/);
  assert.ok(!(await session(d, "S-OTHER")).active().includes("job"));
});
