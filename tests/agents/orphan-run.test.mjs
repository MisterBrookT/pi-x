// User request: Fix phi-personal issue #168: workflow run whose parent session ended hands its question to the directory's current session or lead/desk, and can answer/cancel.
// 2026-12-21
import test from "node:test";
import assert from "node:assert/strict";
import { orphanRecipient } from "../../plugins/agents/runner.ts";

test("an orphaned run goes to the live session holding its directory, then its area lead", () => {
  const sessions = [
    { id: "desk", cwd: "/w", role: "desk" },
    { id: "tools", cwd: "/w/tools", role: "meta" },
    { id: "current", cwd: "/w/tools/repo" },
  ];
  assert.equal(orphanRecipient(sessions, "/w/tools/repo/src"), "current");
  assert.equal(orphanRecipient(sessions.filter(s => s.id !== "current"), "/w/tools/repo/src"), "tools");
});
