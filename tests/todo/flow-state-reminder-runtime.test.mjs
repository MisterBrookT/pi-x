// @area background/subagents @speed pr
import assert from "node:assert/strict";
import test from "node:test";
import registerTodo from "../../plugins/todo/index.ts";
import { piSession, say, call } from "../helpers/pi-session.mjs";

const options = { timeout: 15000 };
const reminders = (h, type) => h.sm.getBranch().filter(entry => entry.type === "custom_message" && entry.customType === type);
const text = request => JSON.stringify(request.messages);
const assertAppendOnly = (requests) => {
  for (let i = 1; i < requests.length; i++) {
    assert.deepEqual(requests[i].messages.slice(0, requests[i - 1].messages.length), requests[i - 1].messages,
      `request ${i} must retain every message from request ${i - 1}, including state reminders`);
    // Pi 0.86 appends structured system/tool patches. The replayed effective
    // prompt may change; the cache contract is the unchanged transcript prefix.
  }
};

test("todo updates are durable after tool results, deduplicated, and do not start extra turns", options, async t => {
  const h = await piSession(t, ({ index }) => {
    if (index === 0) return call("update_plan", { plan: [{ step: "Inspect", status: "in_progress" }, { step: "Check", status: "pending", after: [1] }] });
    if (index === 1) return call("update_plan", { plan: [{ step: "Inspect", status: "completed" }, { step: "Check", status: "in_progress", after: [1] }] });
    if (index === 2) return call("update_plan", { explanation: "no change", plan: [{ step: "Inspect", status: "completed" }, { step: "Check", status: "in_progress", after: [1] }] });
    return say("Ready.");
  }, { extensions: [registerTodo], tools: ["update_plan", "bash"] });
  await h.session.prompt("Inspect and check.");
  assert.equal(h.requests.length, 4);
  assertAppendOnly(h.requests);
  assert.equal(reminders(h, "phi-todo-state").length, 0, "todo calls inject no list; the result carries it (brook 11-09)");
  assert.match(text(h.requests[2]), /\[→\] Check/, "the set call and its result carry the change");
  for (const request of h.requests.slice(1)) {
    const messages = request.messages;
    for (let i = 0; i < messages.length; i++) {
      if (messages[i].role !== "assistant") continue;
      const calls = messages[i].content.filter(part => part.type === "toolCall");
      for (const [offset, tool] of calls.entries()) {
        assert.equal(messages[i + offset + 1]?.role, "toolResult", "no reminder may split tool calls and results");
        assert.equal(messages[i + offset + 1]?.toolCallId, tool.id);
      }
    }
  }
  assert.deepEqual(h.extensionErrors, []);
});

// brook 2026-11-25: goal removed, todo kept; the todo plan alone survives reload and compaction.
test("reload reuses the saved todo reminder and compaction restores the plan once", options, async t => {
  const pending = pi => pi.events.on("phi:background-state:query", query => { query.running += 1; });
  const compact = pi => pi.on("session_before_compact", (_event, ctx) => ({ compaction: {
    summary: "Earlier context omitted; no todo details retained.",
    firstKeptEntryId: ctx.sessionManager.getLeafId(), tokensBefore: 10000,
  } }));
  const h = await piSession(t, ({ index }) => index === 0
    ? call("update_plan", { plan: [{ step: "Keep the exact plan", status: "pending" }] }) : say("Waiting."), {
    extensions: [registerTodo, pending, compact], tools: ["update_plan"],
    settings: { compaction: { enabled: false, keepRecentTokens: 1, reserveTokens: 1 }, retry: { enabled: false } },
  });
  await h.session.prompt("Plan it.");
  const count = () => reminders(h, "phi-todo-state").length;
  // brook 11-09: the todo list is injected only after compaction, so it starts at 0.
  assert.equal(count(), 0);
  await h.session.reload();
  assert.equal(count(), 0, "reload adds no reminder");
  await h.session.prompt("Check progress.");
  assertAppendOnly(h.requests);
  await h.session.compact();
  assert.equal(count(), 1, "the plan lost to compaction is restored once");
  const requestCount = h.requests.length;
  await h.session.prompt("Check again.");
  assert.match(text(h.requests.at(-1)), /Keep the exact plan/);
  assertAppendOnly(h.requests.slice(requestCount));
  assert.equal(count(), 1);
  assert.deepEqual(h.extensionErrors, []);
});
