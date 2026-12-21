// @area chat @speed commit
import { setKnobs, tempKnobsHome } from "../helpers/knobs-file.mjs";
tempKnobsHome();
// brook 11-11: questions wait only while brook is online; these tests answer as him.
const { markBrookMessage } = await import("../../plugins/core/ask-timeout.ts");
const { host } = await import("../../plugins/question/host.ts");
markBrookMessage(Date.now());
// The Phi app answers the plugin's host query like this (plugins/question/host.ts); plain Pi has no answer.
const phiEvents = (extra = {}) => ({ on: () => () => {}, emit: (n, d) => { if (n === "phi:host:question") Object.assign(d, host()); }, ...extra });
import test from "node:test";
import assert from "node:assert/strict";
import { visibleWidth } from "@earendil-works/pi-tui";
import { renderQuestion } from "../../plugins/question/index.ts";

const plain = { fg: (_c, t) => t, bold: t => t };
const options = [
  { label: "Now", description: "Set up the package and release it" },
  { label: "Later", description: "Keep one package for now" },
  { label: "Something else", description: "Type your own answer", isOther: true },
];

test("question picker is a quiet Codex-style list: no borders, numbered, aligned descriptions, key hint", () => {
  const lines = renderQuestion({ question: "When should I split it?", options, selected: 1, editMode: false, editorLines: [] }, 80, plain);
  const text = lines.join("\n");
  assert.doesNotMatch(text, /─/, "no rule lines");
  assert.match(text, /^  When should I split it\?$/m);
  assert.match(text, /^    1\. Now {13}Set up the package and release it$/m, "descriptions line up in one column");
  assert.match(text, /^  › 2\. Later {11}Keep one package for now$/m, "› marks the current option");
  assert.match(text, /1–3 or enter to choose/);
  for (const line of lines) assert.ok(visibleWidth(line) <= 80);
});

test("narrow terminals put descriptions under the option and never overflow", () => {
  const lines = renderQuestion({ question: "When should I split the remote package out of the bundle?", options, selected: 0, editMode: false, editorLines: [] }, 34, plain);
  assert.match(lines.join("\n"), /^  › 1\. Now\n       Set up the package and/m);
  for (const line of lines) assert.ok(visibleWidth(line) <= 34, JSON.stringify(line));
});

test("number and j/k keys also work under the Kitty keyboard protocol", async () => {
  const { keyChar } = await import("../../plugins/question/index.ts");
  assert.equal(keyChar("2"), "2");
  assert.equal(keyChar("\x1b[50u"), "2");
  assert.equal(keyChar("\x1b[106u"), "j");
});

test("the question tool tells the model to ask decisions as choices", async () => {
  let tool;
  const { default: register } = await import("../../plugins/question/index.ts");
  register({ registerTool: t => { tool = t; }, events: { on: () => () => {}, emit() {} } });
  assert.ok(tool.promptSnippet);
  assert.match(tool.promptGuidelines.join(" "), /instead of asking in your reply/);
});

// brook 11-11 replaced the 2-min timer: offline (no message in 30 min) picks the first option at once (tests/core/ask-timeout.test.mjs).
test("offline: a question takes the first option at once, says so to the agent, and shows it", async () => {
  const { default: register } = await import("../../plugins/question/index.ts");
  let tool;
  register({ registerTool: t => { tool = t; }, events: phiEvents() });
  markBrookMessage(Date.now() - 60 * 60_000);
  try {
    const ctx = { mode: "tui", ui: { custom: () => { throw new Error("no picker offline"); } } };
    const r = await tool.execute("q1", { question: "Ship now?", options: [{ label: "Ship" }, { label: "Wait" }] }, undefined, undefined, ctx);
    assert.match(r.content[0].text, /brook is offline \(no message in 30 min\): picked "Ship"/);
    assert.equal(r.details.offline, true);
    assert.match(tool.renderResult(r, {}, plain, {}).render(100).join(""), /picked 1\. Ship/);
  } finally { markBrookMessage(Date.now()); }
});

test("several questions in one call: header strip, ←→, review page, one submit, labelled answers", async () => {
  const { default: register, renderMulti, askedList } = await import("../../plugins/question/index.ts");
  const qs = askedList({ questions: [
    { header: "Scope", question: "How much?", options: [{ label: "Small" }, { label: "Full" }] },
    { header: "Deploy", question: "When?", options: [{ label: "Now" }, { label: "Later" }] },
  ] });
  const strip = renderMulti({ qs, answers: ["Small", undefined], tab: 1, selected: 0, editMode: false, editorLines: [] }, 80, plain).join("\n");
  assert.match(strip, /✓ Scope {3}Deploy {3}Submit/);
  assert.match(strip, /←→ questions/);
  assert.match(renderMulti({ qs, answers: ["Small", undefined], tab: 2, selected: 0, editMode: false, editorLines: [] }, 80, plain).join("\n"), /Deploy: not answered[\s\S]*1 left/);

  let tool; const opened = [];
  register({ registerTool: t => { tool = t; }, events: phiEvents({ emit: (n, d) => { if (n === "phi:host:question") Object.assign(d, host()); else opened.push(d); } }) });
  const keys = ["1", "\x1b[C", "\x1b[D", "2", "\r"]; // Small (moves on), → review, ← back, Later, submit
  const ctx = { mode: "tui", ui: { custom: f => new Promise(res => { const c = f({ requestRender() {} }, plain, {}, res); for (const k of keys) c.handleInput(k); }) } };
  const r = await tool.execute("m1", { questions: qs }, undefined, undefined, ctx);
  assert.equal(r.content[0].text, "User answered:\nScope: Small\nDeploy: Later");
  assert.equal(opened[0].questions.length, 2, "the phone gets every question");
  assert.match(tool.renderResult(r, {}, plain, {}).render(80).join(""), /Scope: Small, Deploy: Later/);
});

test("several questions: a phone JSON-array answer wins; offline takes each first option", async () => {
  const { default: register, parseMultiAnswer } = await import("../../plugins/question/index.ts");
  assert.deepEqual(parseMultiAnswer('["a"," b "]', 2), ["a", "b"]);
  assert.equal(parseMultiAnswer('["a"]', 2), undefined);
  assert.equal(parseMultiAnswer("a", 2), undefined);
  const qs = [{ header: "A", question: "?", options: [{ label: "A1" }, { label: "A2" }] }, { header: "B", question: "?", options: [{ label: "B1" }] }];
  let tool, listener;
  register({ registerTool: t => { tool = t; }, events: phiEvents({ on: (_n, f) => { listener = f; return () => {}; } }) });
  const ctx = { mode: "tui", ui: { custom: f => new Promise(res => { f({ requestRender() {} }, plain, {}, res); listener({ id: "m2", answer: '["A2","my own"]' }); }) } };
  const r = await tool.execute("m2", { questions: qs }, undefined, undefined, ctx);
  assert.equal(r.content[0].text, "User answered:\nA: A2\nB: my own (wrote)");
  markBrookMessage(Date.now() - 60 * 60_000);
  try {
    const idle = { mode: "tui", ui: { custom: f => new Promise(res => { f({ requestRender() {} }, plain, {}, res); }) } };
    const t = await tool.execute("m3", { questions: qs }, undefined, undefined, idle);
    assert.match(t.content[0].text, /offline[^\n]*picked each first option:\nA: A1\nB: B1/);
  } finally { markBrookMessage(Date.now()); }
});

test("the single-question form still works unchanged", async () => {
  const { askedList } = await import("../../plugins/question/index.ts");
  assert.deepEqual(askedList({ question: "Q?", options: [{ label: "x" }] }), [{ header: "", question: "Q?", options: [{ label: "x" }] }]);
});

test("context: a few markdown lines sit above the question (single and per tab), and reach the phone", async () => {
  const { askedList, renderMulti } = await import("../../plugins/question/index.ts");
  const ctxText = "Found **two** builds:\n- old one is stale\n- new one passes `check`";
  const one = renderQuestion({ question: "Ship which?", context: ctxText, options, selected: 0, editMode: false, editorLines: [] }, 80, plain).join("\n");
  assert.match(one, /^  Found two builds:\n  • old one is stale\n  • new one passes check\n\n  Question\n  Ship which\?/m);
  const long = renderQuestion({ question: "Q", context: Array.from({ length: 20 }, (_, i) => "line " + i).join("\n"), options, selected: 0, editMode: false, editorLines: [] }, 80, plain).join("\n");
  assert.match(long, /line 6\n  …/, "long context is capped so the picker stays short");
  const qs = askedList({ questions: [{ header: "A", question: "a?", context: "Why A", options: [{ label: "x" }] }, { header: "B", question: "b?", context: "Why B", options: [{ label: "y" }] }] });
  assert.match(renderMulti({ qs, answers: [undefined, undefined], tab: 1, selected: 0, editMode: false, editorLines: [] }, 80, plain).join("\n"), /Why B\n\n  Question\n  b\?/);
  assert.equal(askedList({ question: "q", context: "  ", options: [] })[0].context, undefined);
  const { multiQuestions } = await import("../../plugins/remote/hub/remote-hub.ts");
  assert.equal(multiQuestions(qs).questions[1].context, "Why B");
});

test("no jitter: the working spinner is hidden while the picker is open and comes back after", async () => {
  const { default: register } = await import("../../plugins/question/index.ts");
  let tool; const seen = [];
  register({ registerTool: t => { tool = t; }, events: { on: () => () => {}, emit() {} } });
  const ctx = { mode: "tui", ui: { setWorkingVisible: v => seen.push(v), custom: f => new Promise(res => { f({ requestRender() {} }, plain, {}, res); seen.push("open"); res(null); }) } };
  await tool.execute("j1", { question: "Q?", options: [{ label: "a" }] }, undefined, undefined, ctx);
  await tool.execute("j2", { questions: [{ header: "A", question: "?", options: [{ label: "a" }] }, { header: "B", question: "?", options: [{ label: "b" }] }] }, undefined, undefined, ctx);
  assert.deepEqual(seen, [false, "open", true, false, "open", true]);
});

test("phone: the question card shows its context above the question", async () => {
  const { remoteAppHtml } = await import("../../plugins/remote/web/build.ts");
  const html = typeof remoteAppHtml === "function" ? remoteAppHtml() : remoteAppHtml;
  const src = html.match(/function askCtx[\s\S]*?\n/)[0] + html.match(/const mqState=[\s\S]*?\nfunction askCard[\s\S]*?\n/)[0];
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  const askCard = new Function("esc", src + "return askCard")(esc);
  assert.match(askCard({ id: "q", question: "Ship?", context: "**Two** builds\n- new passes", options: [{ label: "a" }] }), /<div class="ask-ctx">Two builds\n• new passes<\/div><span class="ask-kicker">Question/);
  assert.match(askCard({ id: "q", question: "x", options: [], questions: [{ header: "A", question: "a?", context: "Why A", options: [] }, { header: "B", question: "b?", options: [] }] }), /1\/2, A<\/span>[\s\S]*<div class="mq-body"><div class="ask-ctx">Why A<\/div><p>a\?/);
});
