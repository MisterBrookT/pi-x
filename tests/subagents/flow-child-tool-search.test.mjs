// @area background/subagents @speed commit
// brook 2026-05-13: "Subagents get the same tools as the parent session: add tool_search
// to children the same way as codemode" — helpers could not reach deferred tools.
// brook 2026-12-15: pi-subagents is the npm package (no patch); Phi's plugin adds tool_search inside the child
// (PI_SUBAGENT_CHILD=1, where pi-subagents loads Phi's plugins as ambient extensions): plugins/subagents/child.ts.
import test from "node:test";
import assert from "node:assert/strict";
import { createJiti } from "jiti";
const { addToolSearch } = await createJiti(import.meta.url).import("../../plugins/subagents/child.ts");

function child(existing = []) {
  const tools = [...existing], h = {};
  const pi = { on: (e, f) => { (h[e] ??= []).push(f); }, getAllTools: () => tools.map(name => ({ name })), registerTool: t => tools.push(t.name) };
  addToolSearch(pi);
  for (const f of h.session_start) f({}, {});
  return tools;
}

test("a child session gets Pi's tool_search like the parent CLI does", () => {
  assert.deepEqual(child(), ["tool_search"]);
});

test("a child that already has tool_search does not get a second one", () => {
  assert.deepEqual(child(["tool_search"]), ["tool_search"]);
});
