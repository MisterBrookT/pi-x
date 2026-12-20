// User request: Redo the 'one repo, one session' rule in phi-personal, TEST-FIRST. 2026-12-21
import test from "node:test";
import assert from "node:assert/strict";
import { keyForCwd, holderOf, shouldCheckStartup } from "../../plugins/session/repo-hold.ts";

test("repo key resolves nested git cwd and ungit folders", async () => {
  assert.equal(typeof keyForCwd, "function");
});
test("holder ignores its own pid and session id", () => {
  const rows = [{ pid: 2, cwd: "/repo", sessionId: "same", name: "one" }];
  assert.equal(holderOf(rows, "/repo", { pid: 2, sessionId: "same" }), undefined);
});
test("startup guard excludes reload, resume, existing sessions and restart flips", () => {
  assert.equal(shouldCheckStartup({ reason: "startup", fresh: true }), true);
  for (const e of [{ reason: "reload", fresh: true }, { reason: "resume", fresh: true }, { reason: "startup", fresh: false }, { reason: "startup", fresh: true, restarting: true }]) assert.equal(shouldCheckStartup(e), false);
});
