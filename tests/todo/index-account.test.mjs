// @area job/subagents @speed commit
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
import { VOLATILE_TAIL } from "../../plugins/phi-anthropic/stream.ts";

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


test("job end names the step in one line; compaction re-injects the list once", async () => {
  const h = harness();
  h.event("session_start");
  await h.call({ plan: [{ step: "run eval", status: "in_progress", job: "3" }, { step: "report", status: "pending", after: [1] }] });
  h.events.emit("phi:background-job-end", { id: "9", state: "completed" });
  assert.equal(h.reminders().length, 0);
  h.events.emit("phi:background-job-end", { id: "3", state: "failed" });
  assert.equal(h.reminders().at(-1).content, "Job 3 failed: update step 1 (run eval)");
  h.event("session_compact");
  assert.match(h.reminders().at(-1).content, /^\[CURRENT PLAN\]\n\[→\] run eval \(waits on job 3\)\n\[ \] report \(after 1\)$/);
  assert.doesNotMatch(h.reminders().at(-1).content, VOLATILE_TAIL);
});