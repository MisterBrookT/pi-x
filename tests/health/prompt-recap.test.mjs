import assert from "node:assert/strict";
import test from "node:test";

const { promptRecap } = await import("../../plugins/health/prompt-recap.ts");

const NOW = Date.parse("2026-12-21T20:00:00Z");

const sources = (overrides = {}) => ({
  jobs: () => [{ id: "7", label: "tests", state: "running", started: NOW - 5 * 60_000 }],
  sessions: () => [{ name: "tools", status: "busy" }, { name: "phi", status: "idle" }],
  dev: () => ({ at: NOW - 5 * 60_000, repos: {
    phi: { prs: [{ number: 201, title: "ship it", state: "OPEN", createdAt: "2026-12-21T18:00:00Z", mergedAt: null }], runs: [{ workflowName: "CI", status: "completed", conclusion: "success", createdAt: "2026-12-21T19:30:00Z", updatedAt: "2026-12-21T19:35:00Z", headBranch: "main" }], commits: [] },
  } }),
  release: () => ({ running: "candidate", live: "live" }),
  blockers: () => ["release: relay deploy pending", "4u: answer the review"],
  completed: () => ["abc123 fix recap", "def456 tests"],
  ...overrides,
});

test("prompt recap is deterministic and labels cached, local and unavailable evidence", () => {
  const text = promptRecap(sources(), NOW);
  assert.match(text, /Prompt recap \(today; local state only\)/);
  assert.match(text, /Active jobs \(current session\)[\s\S]*tests \(running, 5.0m ago\)/);
  assert.match(text, /Tracked sessions[\s\S]*tools \(busy\)[\s\S]*phi \(idle\)/);
  assert.match(text, /Open PRs \/ CI \(cache 5\.0m ago\)[\s\S]*phi #201 ship it[\s\S]*CI: success/);
  assert.match(text, /Release candidate \/ live[\s\S]*candidate: candidate[\s\S]*live: live/);
  assert.match(text, /Blockers[\s\S]*relay deploy pending[\s\S]*answer the review/);
  assert.match(text, /Completed today \(local git evidence\)[\s\S]*abc123 fix recap/);
});

test("prompt recap does not infer missing state and marks stale cache", () => {
  const text = promptRecap(sources({
    jobs: () => [], sessions: () => [], dev: () => ({ at: NOW - 2 * 60 * 60_000, repos: {} }),
    release: () => ({ live: "live" }), blockers: () => [], completed: () => [],
  }), NOW);
  assert.match(text, /No running jobs reported/);
  assert.match(text, /No tracked sessions reported/);
  assert.match(text, /Open PRs \/ CI \(stale, cache 2\.0h ago\)/);
  assert.match(text, /No cached PR or CI rows/);
  assert.match(text, /candidate: unavailable from local state/);
  assert.match(text, /No blockers reported/);
  assert.match(text, /No completed work in the local git window/);
});
