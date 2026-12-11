// @area background/subagents @speed commit
// @passes-on-base env isolation only: the tests fail when node --test inherits PI_SUBAGENT_CHILD (a pi subagent shell), not on a clean base
import test from "node:test";
import assert from "node:assert/strict";
// 12-10: run from a pi subagent, `node --test` inherited PI_SUBAGENT_CHILD=1 and this read as a child; start as a top session.
delete process.env.PI_SUBAGENT_CHILD;
import { ensureSubagentActive } from "../../plugins/subagents/active-tool.ts";

const fake = (active, all = ["read", "subagent"]) => {
  const calls = [];
  return { calls, getActiveTools: () => active, getAllTools: () => all.map(name => ({ name })), setActiveTools: t => calls.push(t) };
};

// A resumed session whose recorded active tools lack `subagent` gets it back on session_start.
test("resumed session without subagent active gets it added", () => {
  const pi = fake(["read"]);
  ensureSubagentActive(pi);
  assert.deepEqual(pi.calls, [["read", "subagent"]]);
});

// Already active, or not registered: leave the selection alone.
test("no change when already active or not registered", () => {
  const a = fake(["read", "subagent"]); ensureSubagentActive(a); assert.deepEqual(a.calls, []);
  const b = fake(["read"], ["read"]); ensureSubagentActive(b); assert.deepEqual(b.calls, []);
});

// A child keeps the tool selection its parent chose.
test("subagent children are left alone", () => {
  process.env.PI_SUBAGENT_CHILD = "1";
  try { const pi = fake(["read"]); ensureSubagentActive(pi); assert.deepEqual(pi.calls, []); }
  finally { delete process.env.PI_SUBAGENT_CHILD; }
});
