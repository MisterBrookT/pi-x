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

test("lines/<id> is a memory card, listed with the others", () => {
  assert.equal(mem.cardName("lines/kestrel-launch"), "lines/kestrel-launch");
  const d = fixture();
  assert.deepEqual(mem.listCards(d).map(c => c.name).filter(n => n.startsWith("lines/")), ["lines/kestrel-launch", "lines/phd"]);
});

test("a line session reads about brook, its own line card and the people it names, not other lines", () => {
  const text = mem.lineMemory(fixture(), "kestrel-launch");
  assert.match(text, /brook is a PhD student/);
  assert.match(text, /Oak wants charts named Kestrel/);
  assert.match(text, /runs the Kestrel launch/, "people named on the card come along");
  assert.doesNotMatch(text, /AAAI rebuttal/, "another line's card stays out");
  assert.doesNotMatch(text, /lab mentor/);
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

test("the owner session of a line gets the shared memory and can write to it, saved under its name", async () => {
  const d = fixture();
  const s = await session(d, "S-KESTREL");
  assert.ok(s.active().includes("memory"), "memory tool on for a line owner");
  assert.match(s.prompt, /Shared memory \(line "Kestrel launch", id kestrel-launch\)/);
  assert.match(s.prompt, /Oak wants charts named Kestrel/);
  await s.tools.get("memory").execute("x", { card: "lines/kestrel-launch", add: ["First live trade on Monday"] }, undefined, undefined, s.ctx);
  assert.match(readFileSync(join(d, "memory", "lines", "kestrel-launch.md"), "utf8"), /First live trade on Monday \(from mango\)/);
  assert.match(readFileSync(join(d, "memory.log"), "utf8"), /lines\/kestrel-launch \+ .*First live trade/);
  const bad = await s.tools.get("memory").execute("x", { card: "foryou", add: ["x"] }, undefined, undefined, s.ctx);
  assert.match(bad.content[0].text, /Nothing changed/, "a line session cannot edit For you's own rules");
});

test("a session that owns no line is untouched: no memory tool, no injected memory", async () => {
  const s = await session(fixture(), "S-OTHER");
  assert.ok(!s.active().includes("memory"));
  assert.equal(s.prompt, undefined);
});
