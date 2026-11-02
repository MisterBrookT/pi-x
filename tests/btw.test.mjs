import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { jobContext, layout, saveNotes, sideMessages, systemPrompt } from "../plugins/btw/btw.ts";
import registerBtw from "../plugins/btw/index.ts";

const id = s => s, paint = { bar: id, q: id, dim: id, accent: id, border: id };
const entries = [
  { type: "message", message: { role: "user", content: "tune the bins" } },
  { type: "message", message: { role: "assistant", content: [{ type: "text", text: "Looking at cost-scaled bins." }, { type: "toolCall", name: "bash", arguments: { command: "ls" } }] } },
  { type: "message", message: { role: "toolResult", toolName: "todo", content: [{ type: "text", text: "1 [active] fix bins" }] } },
];

test("btw context: read-only snapshot of messages, tool calls and the latest todo; the side chat sends only its own Q&A", () => {
  const c = jobContext(entries);
  assert.match(c, /USER: tune the bins/); assert.match(c, /ASSISTANT: Looking at cost-scaled bins/); assert.match(c, /\[tool bash/); assert.match(c, /LATEST TODO STATE:\n1 \[active\] fix bins/);
  assert.match(systemPrompt(c, "Working"), /cannot act, run tools/);
  const m = sideMessages([{ q: "what is c?", a: "13 bp" }, { q: "x", a: "(failed)", error: true }], "and bins?");
  assert.deepEqual(m.map(x => [x.role, x.content[0].text]), [["user", "what is c?"], ["assistant", "13 bp"], ["user", "and bins?"]]);
  assert.ok(jobContext(Array(200).fill(entries[1]), 1000).length < 1100, "long jobs are cut from the front");
});

test("btw layout: yellow bar, Q&A, 'btw ›' input and the job line fill the screen; PageUp scrolls back", () => {
  const turns = Array.from({ length: 12 }, (_, i) => ({ q: `q${i}`, a: `a${i}` }));
  const L = layout({ width: 80, rows: 20, turns, input: ["───", " btw › hi", "───"], job: "job: Working  4,210 / 33,060", paint });
  assert.equal(L.length, 20);
  assert.match(L[0], /btw: side chat \(the job keeps running\).*Esc back to job/);
  assert.match(L[17], /btw ›/); assert.match(L[19], /job: Working/);
  assert.ok(L.some(l => l.includes("a11")), "newest at the bottom");
  const up = layout({ width: 80, rows: 20, turns, input: ["-", "-", "-"], job: "j", back: 10, paint });
  assert.ok(!up.some(l => l.includes("a11")) && up.some(l => l.includes("a7")), "PageUp shows older turns");
});

test("btw save appends the answered Q&A to the notes file", async () => {
  const f = join(mkdtempSync(join(tmpdir(), "btw-")), "n.md");
  assert.equal(await saveNotes([{ q: "a?", a: "b" }, { q: "c?", a: "x", error: true }], "s1", f), 1);
  await saveNotes([{ q: "d?", a: "e" }], "s1", f);
  const t = readFileSync(f, "utf8"); assert.match(t, /\*\*Q:\*\* a\?\n\nb/); assert.match(t, /\*\*Q:\*\* d\?\n\ne/); assert.doesNotMatch(t, /c\?/);
});

test("/btw over the real command shape: covers the screen as an overlay, streams its own answer, writes nothing to the session, Esc closes and history comes back", async () => {
  const cmds = {}, on = {}, appended = [], sent = [];
  const pi = { on: (e, f) => { (on[e] ??= []).push(f); }, registerCommand: (n, o) => { cmds[n] = o; }, events: { emit() {}, on() {} }, appendEntry: (...a) => appended.push(a), sendMessage: (...a) => sent.push(a), sendUserMessage: (...a) => sent.push(a) };
  registerBtw(pi);
  let seen;
  const model = { id: "m", provider: "p" };
  const ctx = (onShow) => ({ hasUI: true, model, sessionManager: { getBranch: () => entries, getSessionId: () => "s1", getSessionName: () => "s1" },
    modelRegistry: { streamSimple: (_m, c) => { seen = c; const evs = [{ type: "text_delta", delta: "The 7 " }, { type: "text_delta", delta: "ranges." }]; return { async *[Symbol.asyncIterator]() { for (const e of evs) yield e; }, result: async () => ({ stopReason: "stop", content: [] }) }; } },
    ui: { custom: async (factory, opts) => { assert.equal(opts.overlay, true); assert.equal(opts.overlayOptions.width, "100%");
      let closed = false; const tui = { requestRender() {}, terminal: { rows: 24 } };
      const theme = { fg: (_c, s) => s, bg: (_c, s) => s };
      const c = await factory(tui, theme, {}, () => { closed = true; });
      await onShow(c, () => closed); c.dispose?.(); } } });
  await cmds.btw.handler("what are bins?", ctx(async (c, closed) => {
    await new Promise(r => setTimeout(r, 10));
    const out = c.render(80).join("\n");
    assert.match(out, /› what are bins\?/); assert.match(out, /The 7 ranges\./); assert.match(out, /btw ›/);
    c.handleInput("\x1b"); assert.equal(closed(), true, "Esc goes back to the job");
  }));
  assert.match(seen.systemPrompt, /tune the bins/); assert.equal(seen.messages.at(-1).content[0].text, "what are bins?");
  assert.deepEqual([appended, sent], [[], []], "nothing is written to the session or sent to the agent");
  await cmds.btw.handler("", ctx(async (c) => { assert.match(c.render(80).join("\n"), /The 7 ranges\./, "/btw again restores the side chat"); }));
  for (const f of on.session_start) f({}, {});
  await cmds.btw.handler("", ctx(async (c) => { assert.doesNotMatch(c.render(80).join("\n"), /The 7 ranges/, "a new session starts empty"); }));
});

test("btw answers show plain text, not raw markdown stars", () => {
  const L = layout({ width: 60, rows: 8, turns: [{ q: "n?", a: "It's on **6** in `run`." }], input: ["-", "-", "-"], job: "j", paint });
  assert.ok(L.some(l => l.includes("It's on 6 in run.")));
});
