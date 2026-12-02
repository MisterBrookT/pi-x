// @area 4u @speed commit
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";
const jiti = createJiti(import.meta.url);
const mem = await jiti.import("../../plugins/foryou/proactive-memory.ts");
const forYou = (await jiti.import("../../plugins/foryou/index.ts")).default;

function fixture() {
  const d = mkdtempSync(join(tmpdir(), "mem-"));
  mkdirSync(join(d, "memory"), { recursive: true });
  writeFileSync(join(d, "memory", "SKILL.md"), "# Proactive memory\n\n## About me\n- brook is a PhD student\n");
  writeFileSync(join(d, "memory", "people.md"), "# People\n\n## Oak\n- runs the Kestrel launch\n\n## 萧然\n- lab mentor\n");
  writeFileSync(join(d, "lines.json"), JSON.stringify([
    { id: "kestrel-launch", name: "Kestrel launch", state: "", updated: "", owner: { id: "S-KESTREL", name: "mango", status: "", at: "" } },
    { id: "phd", name: "PhD", state: "", updated: "" },
  ]));
  return d;
}

test("no line cards (brook 11-08): lines/<id> is not a card name; a line session reads only about brook (its folder's AGENTS.md carries the line's rules)", () => {
  assert.equal(mem.cardName("lines/kestrel-launch"), undefined);
  assert.equal(mem.cardName("people/Oak"), undefined, "brook 12-01: people are table rows, not cards");
  const text = mem.lineMemory(fixture(), "kestrel-launch");
  assert.match(text, /brook is a PhD student/);
  assert.doesNotMatch(text, /Oak wants charts named Kestrel|AAAI rebuttal/, "old line cards are not read");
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

// brook 11-10 (later): "everything added to skill or memory should be approved first, and you can automatically suggest."

test("a session that owns no line is untouched: no memory tool, no injected memory", async () => {
  const s = await session(fixture(), "S-OTHER");
  assert.ok(!s.active().includes("memory"));
  assert.equal(s.prompt, undefined);
});

