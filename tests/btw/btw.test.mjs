// @area chat @group commit
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bodyLines, forkMessages, layout, runTurn, saveNotes, scrollBy } from "../../plugins/btw/btw.ts";
import registerBtw from "../../plugins/btw/index.ts";

const id = s => s, paint = { bar: id, q: id, dim: id };
const user = t => ({ role: "user", content: [{ type: "text", text: t }], timestamp: 1 });
const asst = (content, stopReason = "stop") => ({ role: "assistant", content, stopReason, api: "", provider: "", model: "", usage: {}, timestamp: 1 });
const streamOf = (msg) => { const evs = msg.content.filter(b => b.type === "text").map(b => ({ type: "text_delta", delta: b.text })); return { async *[Symbol.asyncIterator]() { for (const e of evs) yield e; }, result: async () => msg }; };

test("fork: a deep copy of the full session context plus the reply being written; a dangling tool call is cut", () => {
  const session = [user("tune the bins"), asst([{ type: "text", text: "A".repeat(50_000) }]), user("go on")];
  const f = forkMessages(session, "Now on line 85");
  assert.equal(f.length, 4); assert.equal(f[1].content[0].text.length, 50_000, "the full conversation, not a short snapshot");
  assert.match(f[3].content[0].text, /Now on line 85/);
  f[0].content[0].text = "changed"; assert.equal(session[0].content[0].text, "tune the bins", "the fork is a copy");
  assert.equal(forkMessages([user("x"), asst([{ type: "toolCall", id: "t", name: "bash", arguments: {} }])]).length, 1);
});

test("multi-turn fork with read-only tools: tool calls run, results go into the fork only, write tools are refused", async () => {
  const fork = [user("job so far")], lines = [], ran = [];
  const replies = [
    asst([{ type: "toolCall", id: "c1", name: "read", arguments: { path: "a.ts" } }, { type: "toolCall", id: "c2", name: "write", arguments: { path: "x" } }], "toolUse"),
    asst([{ type: "text", text: "a.ts has 3 lines." }]),
    asst([{ type: "text", text: "Yes, still 3." }]),
  ];
  const seen = [];
  const o = { stream: (m) => { seen.push(m.length); return streamOf(replies.shift()); }, tools: [{ name: "read", execute: async (_i, a) => { ran.push(a.path); return { content: [{ type: "text", text: "1\n2\n3" }] }; } }],
    onLine: l => lines.push(l), onDelta: d => lines.push({ kind: "a", text: d }) };
  await runTurn(fork, "how long is a.ts?", o);
  await runTurn(fork, "still?", o);
  assert.deepEqual(ran, ["a.ts"]);
  assert.deepEqual(fork.map(m => m.role), ["user", "user", "assistant", "toolResult", "toolResult", "assistant", "user", "assistant"]);
  assert.equal(fork[4].isError, true); assert.match(fork[4].content[0].text, /not available in the side chat/);
  assert.deepEqual(seen, [2, 5, 7], "the second question sees the first Q&A: multi-turn");
});

test("scroll: follows the bottom while streaming; wheel/PageUp stops following; scrolling back to the end follows again", () => {
  const body = Array.from({ length: 100 }, (_, i) => `line ${i}`);
  const L = (scroll) => layout({ width: 60, rows: 20, body, input: ["-", "btw ›", "-"], job: "job: Working", scroll, paint });
  const { lines, room } = L({ top: 0, follow: true });
  assert.equal(lines.length, 20); assert.match(lines[0], /btw: side chat \(the job keeps running\).*Esc end/);
  assert.ok(lines.includes("line 99"), "following: newest line visible");
  let s = scrollBy({ top: 0, follow: true }, -30, body.length, room);
  assert.equal(s.follow, false); assert.equal(s.top, 100 - room - 30);
  const up = L(s).lines; assert.ok(!up.includes("line 99")); assert.match(up[room], /↓ 30 more lines/);
  body.push("line 100"); assert.equal(L(s).lines[1], `line ${s.top}`, "new streamed text does not move a scrolled-up view");
  s = scrollBy(s, 999, body.length, room); assert.equal(s.follow, true);
  assert.equal(scrollBy({ top: 0, follow: true }, -999, body.length, room).top, 0);
});

test("long answers wrap inside the width and plain text replaces markdown stars", () => {
  const b = bodyLines([{ kind: "q", text: "n?" }, { kind: "a", text: "It's on **6** " + "word ".repeat(40) }], 40, paint);
  assert.ok(b.length > 4 && b.every(l => l.length <= 40)); assert.ok(b.some(l => l.includes("It's on 6")));
});

test("save appends the Q&A to the notes file", async () => {
  const f = join(mkdtempSync(join(tmpdir(), "btw-")), "n.md");
  assert.equal(await saveNotes([{ kind: "q", text: "a?" }, { kind: "tool", text: "read x" }, { kind: "a", text: "b" }], "s1", f), 1);
  assert.match(readFileSync(f, "utf8"), /\*\*Q:\*\* a\?\n\nb/);
});

test("/btw on the real command shape: forks the full session, streams, scrolls on wheel, writes nothing back; Esc clears it and the next /btw forks fresh", async () => {
  const cmds = {}, on = {}, writes = [];
  const pi = { on: (e, f) => { (on[e] ??= []).push(f); }, registerCommand: (n, o) => { cmds[n] = o; }, events: { emit() {}, on() {} }, appendEntry: (...a) => writes.push(a), sendMessage: (...a) => writes.push(a), sendUserMessage: (...a) => writes.push(a) };
  registerBtw(pi);
  let session = [user("tune the bins"), asst([{ type: "text", text: "Working on bins." }])];
  const calls = [], wrote = [];
  const ctx = (onShow) => ({ hasUI: true, cwd: process.cwd(), model: { id: "m" }, getSystemPrompt: () => "SYS", isIdle: () => false,
    sessionManager: { buildSessionContext: () => ({ messages: session }), getSessionId: () => "s1", getSessionName: () => "s1" },
    modelRegistry: { streamSimple: (_m, c) => { calls.push(structuredClone(c.messages)); calls.at(-1).sys = c.systemPrompt; calls.at(-1).tools = c.tools.map(t => t.name); return streamOf(asst([{ type: "text", text: "Answer " + "long ".repeat(400) }])); } },
    ui: { custom: async (factory, opts) => { assert.equal(opts.overlay, true);
      let closed = false; const tui = { requestRender() {}, terminal: { rows: 24, write: (s) => wrote.push(s) } }, theme = { fg: (_c, s) => s, bg: (_c, s) => s };
      const c = await factory(tui, theme, {}, () => { closed = true; }); await onShow(c, () => closed); c.dispose?.(); } } });
  await cmds.btw.handler("what are bins?", ctx(async (c, closed) => {
    await new Promise(r => setTimeout(r, 10));
    let out = c.render(80); assert.match(out.join("\n"), /long long/); assert.match(out.at(-1), /job: Working/);
    assert.doesNotMatch(out.join("\n"), /↓/, "follows the bottom");
    assert.deepEqual(c.handleMouse({ type: "wheel", wheelDelta: -5 }), { handled: true });
    out = c.render(80); assert.match(out.join("\n"), /↓ 5 more lines/, "the wheel scrolls the side chat");
    c.handleInput("\x1b[<64;10;5M"); assert.match(c.render(80).join("\n"), /↓ 8 more lines/, "regular mode: the terminal's wheel report scrolls up 3");
    c.handleInput("\x1b[<65;10;5M"); c.handleInput("\x1b[<0;10;5M"); assert.match(c.render(80).join("\n"), /↓ 5 more lines/, "wheel down; a click is swallowed, not typed");
    c.handleInput("\x1b[5~"); assert.match(c.render(80).join("\n"), /↓ \d\d more lines/, "PageUp scrolls further");
    c.handleInput("\x1b"); assert.equal(closed(), true);
  }));
  assert.match(calls[0].sys, /side chat.*fork/s);
  assert.deepEqual(wrote.slice(0, 2), ["\x1b[?1000h\x1b[?1006h", "\x1b[?1006l\x1b[?1000l"], "wheel reporting on while open, off after Esc");
  assert.deepEqual(calls[0].tools, ["read", "grep", "find", "ls"]);
  assert.deepEqual(calls[0].map(m => m.content[0].text), ["tune the bins", "Working on bins.", "what are bins?"], "fork of the full session + question");
  assert.equal(session.length, 2); assert.deepEqual(writes, [], "nothing written to the session");
  session = [...session, user("next step"), asst([{ type: "text", text: "Done step 2." }])];
  await cmds.btw.handler("", ctx(async (c) => {
    assert.doesNotMatch(c.render(80).join("\n"), /what are bins|Answer/, "Esc cleared it: a fresh side chat");
    c.handleInput("h"); c.handleInput("i"); c.handleInput("\r"); await new Promise(r => setTimeout(r, 10));
  }));
  assert.deepEqual(calls[1].map(m => m.content[0].text), ["tune the bins", "Working on bins.", "next step", "Done step 2.", "hi"], "new fork from the new checkpoint, no old side chat");
});
