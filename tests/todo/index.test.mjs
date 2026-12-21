// @area job/subagents @speed commit
// @passes-on-base repo split 3b (2026-12-10): personal-plugin cases moved to phi-personal; the base cases are unchanged
// brook 11-10: "todo we also use update_plan, that's simpler way to understand", plus "we can also add explanation".
// One call sends the whole plan, like Codex: { plan: [{ step, status: pending|in_progress|completed, after?, job? }], explanation? }.
// No ids, parentId, agent or blocked style. Keep inline "(after 1, 2)" and the job-end reminder. Old todo state still
// loads; a hidden `todo` alias accepts the old replace shape for one release.
import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { SessionManager, createEventBus } from "@earendil-works/pi-coding-agent";
import { validateToolArguments } from "@earendil-works/pi-ai";
import registerPlan from "../../plugins/todo/index.ts";
import { host } from "../../plugins/todo/host.ts";
import { renderTodoList } from "../../plugins/todo/todo-list.ts";
import { remoteAppHtml } from "../../plugins/remote/web/build.ts";
import { screenRows, todoPart } from "../../plugins/core/screen-state.ts";

const harness = (sm = SessionManager.inMemory()) => {
  const handlers = new Map(), tools = new Map(), events = createEventBus(), widgets = {}, notes = [];
  const pi = {
    events, on: (n, h) => handlers.set(n, h), registerTool: v => tools.set(v.name, v), registerCommand() {},
    registerMessageRenderer() {}, getActiveTools: () => ["update_plan"], setActiveTools() {},
    sendMessage(m) { sm.appendCustomMessageEntry(m.customType, m.content, m.display, m.details); },
  };
  events.on("phi:host:todo", part => Object.assign(part, host(pi)));  // the Phi app answers like this (plugins/todo/host.ts)
  registerPlan(pi);
  const ctx = { sessionManager: sm, ui: { setWidget: (k, v) => { widgets[k] = v; }, notify: t => notes.push(t), theme: { fg: (_t, s) => s } } };
  const event = (name, payload = {}) => handlers.get(name)?.(payload, ctx);
  const call = async (input, name = "update_plan") => {
    const tool = tools.get(name);
    const args = validateToolArguments(tool, { type: "toolCall", id: "t", name, arguments: tool.prepareArguments ? tool.prepareArguments(input) : input });
    const r = await tool.execute("t", args, undefined, undefined, ctx);
    sm.appendMessage({ role: "toolResult", toolCallId: "t", toolName: name, ...structuredClone(r), isError: false, timestamp: 0 });
    return r;
  };
  const reminders = () => sm.getBranch().filter(e => e.type === "custom_message" && e.customType === "phi-todo-state");
  return { sm, tools, tool: tools.get("update_plan"), event, call, reminders, events, widgets };
};
const plan = [
  { step: "a1", status: "completed" }, { step: "a2", status: "in_progress" }, { step: "b", status: "pending", after: [1, 2] },
  { step: "c", status: "in_progress" }, { step: "d", status: "pending", after: [4] },
];

test("one action: the whole plan, echoed as [✓] [→] [ ] with (after …) on unfinished steps", async () => {
  const h = harness();
  const r = await h.call({ plan, explanation: "split the work" });
  assert.equal(r.content[0].text, ["split the work", "[✓] a1", "[→] a2", "[ ] b (after 2)", "[→] c", "[ ] d (after 4)"].join("\n"));
  assert.deepEqual(Object.keys(h.tool.parameters.properties).sort(), ["explanation", "plan"]);
  assert.deepEqual(Object.keys(h.tool.parameters.properties.plan.items.properties).sort(), ["after", "job", "status", "step"]);
  assert.doesNotMatch(JSON.stringify(h.tool.parameters), /parentId|agent|dependsOn|"add"|"clear"/);
});

test("validation: bad after numbers and empty steps are rejected, plan unchanged", async () => {
  const h = harness();
  await h.call({ plan: [{ step: "x", status: "pending" }] });
  await assert.rejects(h.call({ plan: [{ step: "x", status: "pending", after: [1] }] }), /after/);
  await assert.rejects(h.call({ plan: [{ step: "x", status: "pending", after: [3] }] }), /after/);
  await assert.rejects(h.call({ plan: [{ step: " ", status: "pending" }] }), /step/);
  h.event("session_start");
  assert.equal(h.widgets["phi-todo"] !== undefined, true);
});

test("prompt lines: whole plan each call, explanation, 4u cards", () => {
  const lines = [harness().tool.promptSnippet, ...harness().tool.promptGuidelines].join("\n");
  assert.match(lines, /Send the whole plan each call\. Mark a step completed and the next one in_progress in the same call\. Update it when the approach changes, with a one-line explanation\. Keep completed steps in the plan until the work is done\./);
  // brook 11-15: moved to 4u.md (hub), not a general rule.
  assert.doesNotMatch(lines, /wait on brook/);
  assert.doesNotMatch(lines, /dependsOn|todo/);
});

test("restore: new state, and old todo results migrate on read", async () => {
  const sm = SessionManager.inMemory();
  sm.appendMessage({ role: "toolResult", toolCallId: "o", toolName: "todo", content: [], isError: false, timestamp: 0, details: { action: "replace", nextId: 4, items: [
    { id: "1", text: "old a", status: "done" }, { id: "2", text: "old b", status: "active", agent: "scout" }, { id: "2.1", text: "kid", status: "pending", parentId: "2", dependsOn: ["1", "2"], job: "7" },
  ] } });
  const h = harness(sm);
  h.event("session_start");
  assert.equal(h.widgets["phi-todo"] !== undefined, true);
  h.event("session_compact");
  assert.match(h.reminders().at(-1).content, /\[✓\] old a\n\[→\] old b\n\[ \] kid \(waits on job 7\) \(after 2\)$/);
  await h.call({ plan: [{ step: "new", status: "pending" }] });
  const h2 = harness(sm);
  h2.event("session_start");
  h2.event("session_compact");
  assert.match(h2.reminders().at(-1).content, /\[ \] new$/);
});

// brook 11-10 ("cool. do it"): the hidden todo alias is gone; update_plan is the only plan tool.
test("no todo alias tool is registered", () => {
  assert.equal(harness().tools.get("todo"), undefined);
});

test("Mac widget and phone bar: same rows, (after …) only on unfinished deps, no blocked tone or nesting", () => {
  const part = todoPart([{ id: "1", text: "a1", status: "done" }, { id: "2", text: "a2", status: "active" }, { id: "3", text: "b", status: "pending", dependsOn: ["1", "2"] }]);
  const tones = [];
  assert.deepEqual(renderTodoList(part.items, 80, (t, s) => (tones.push(t), s)), ["✓ 1 a1", "> 2 a2", "3 b (after 2)"]);
  assert.ok(!tones.includes("blocked"));
  const script = remoteAppHtml.match(/<script>([\s\S]*?)<\/script>/)[1];
  const pick = p => script.split("\n").find(l => l.startsWith(p)) ?? assert.fail(`missing ${p}`);
  const els = {};
  const $ = id => (els[id] ||= { hidden: false, textContent: "", innerHTML: "" });
  const app = runInNewContext([pick("const esc="), pick("const scr="), pick("function renderTodos("), "({renderTodos})"].join("\n"), { $, current: { screen: screenRows({ todo: part }) } });
  app.renderTodos();
  assert.match(els.todoList.innerHTML, /<span class="td-n">3<\/span><span>b<span class="td-after"> \(after 2\)<\/span><\/span>/);
  assert.doesNotMatch(els.todoList.innerHTML, /after 1|child/);
});
