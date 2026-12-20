// @area job/subagents @speed commit
// Issue #154 (brook, 2026-12-21): "Todo strip shows 0/N instead of the live plan". Check: reload with a plan at
// 3/7 -> still 3/7; plan finished -> strip gone.
import assert from "node:assert/strict";
import test from "node:test";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { createEventBus } from "@earendil-works/pi-coding-agent";
import registerPlan from "../../plugins/todo/index.ts";


const boot = (sm) => {
  const handlers = new Map(), tools = new Map(), widgets = {};
  registerPlan({ events: createEventBus(), on: (n, h) => handlers.set(n, h), registerTool: t => tools.set(t.name, t), registerCommand() {},
    registerMessageRenderer() {}, getActiveTools: () => ["update_plan"], setActiveTools() {},
    sendMessage(m) { sm.appendCustomMessageEntry(m.customType, m.content, m.display, m.details); } });
  const ctx = { sessionManager: sm, ui: { setWidget: (k, v) => { widgets[k] = v; }, notify() {}, theme: { fg: (_t, s) => s } } };
  handlers.get("session_start")({}, ctx);
  const call = async plan => {
    const r = await tools.get("update_plan").execute("t", { plan }, undefined, undefined, ctx);
    sm.appendMessage({ role: "toolResult", toolCallId: "t", toolName: "update_plan", ...structuredClone(r), isError: false, timestamp: 0 });
  };
  const line = () => { const w = widgets["phi-todo"]; return w ? w(undefined, ctx.ui.theme).render(200)[0] : undefined; };
  return { call, line };
};
const steps = (done, total, active = 0) => Array.from({ length: total }, (_, i) => ({ step: `s${i + 1}`,
  status: i < done ? "completed" : i < done + active ? "in_progress" : "pending" }));

test("#154: reload keeps 3/7; later calls replace it; a finished plan clears the strip", async () => {

  const sm = SessionManager.inMemory();
  const a = boot(sm);
  await a.call(steps(0, 7, 1));
  await a.call(steps(3, 7, 1));
  assert.match(a.line(), /^todo 3\/7 now: s4/);
  const b = boot(sm); // reload: a fresh plugin instance over the same session
  assert.match(b.line(), /^todo 3\/7 now: s4/);
  await b.call(steps(7, 7));
  assert.equal(b.line(), undefined);
  assert.equal(boot(sm).line(), undefined);
});

// Root cause seen in real sessions (tools 2026-12-20T17:37Z, phi-personal 18:57Z): each rewrite dropped the completed
// steps, so the strip honestly showed 0/9 and 0/6 while work had moved on. The tool must keep done steps in view.
test("#154: a rewrite that drops completed steps is flagged, and the guideline says keep them", async () => {
  const sm = SessionManager.inMemory();
  const tools = new Map();
  registerPlan({ events: createEventBus(), on() {}, registerTool: t => tools.set(t.name, t), registerCommand() {}, registerMessageRenderer() {},
    getActiveTools: () => [], setActiveTools() {}, sendMessage() {} });
  const tool = tools.get("update_plan"), ctx = { sessionManager: sm, ui: { setWidget() {}, notify() {}, theme: { fg: (_t, s) => s } } };
  assert.match(tool.promptGuidelines.join("\n"), /Keep completed steps in the plan/);
  await tool.execute("t", { plan: steps(2, 5, 1) }, undefined, undefined, ctx);
  const r = await tool.execute("t", { plan: [{ step: "s3", status: "in_progress" }, { step: "s4", status: "pending" }, { step: "s5", status: "pending" }] }, undefined, undefined, ctx);
  assert.match(r.content[0].text, /2 completed steps were dropped/);
  const kept = await tool.execute("t", { plan: steps(3, 5, 1) }, undefined, undefined, ctx);
  assert.doesNotMatch(kept.content[0].text, /dropped/);
});
