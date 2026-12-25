import { mkdirSync, mkdtempSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
  release: () => ({ candidate: "cand-2", live: "live-1", reason: "waiting for CI green since 19:40", stability: "stable 3h" }),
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
  assert.match(text, /Release candidate \/ live[\s\S]*candidate: cand-2[\s\S]*live: live-1/);
  assert.match(text, /Blockers[\s\S]*relay deploy pending[\s\S]*answer the review/);
  assert.match(text, /Completed today \(local git evidence\)[\s\S]*abc123 fix recap/);
});

test("prompt recap does not infer missing state and marks stale cache", () => {
  const text = promptRecap(sources({
    jobs: () => [], sessions: () => [], dev: () => ({ at: NOW - 2 * 60 * 60_000, repos: {} }),
    release: () => ({ live: "live-1", candidate: "", reason: "", stability: "" }), blockers: () => [], completed: () => [],
  }), NOW);
  assert.match(text, /No running jobs reported/);
  assert.match(text, /No tracked sessions reported/);
  assert.match(text, /Open PRs \/ CI \(stale, cache 2\.0h ago\)/);
  assert.match(text, /No cached PR or CI rows/);
  assert.match(text, /candidate: unavailable from local state/);
  assert.doesNotMatch(text, /gate:|stability:/, "empty gate and stability are not invented");
  assert.match(text, /No blockers reported/);
  assert.match(text, /No completed work in the local git window/);
});

// brook 2026-12-22: "report real release status via HealthHost injection, not running terminal as candidate".
test("release block shows the candidate distinct from live, the gate reason with its time, and live stability", () => {
  const text = promptRecap(sources(), NOW);
  const block = text.split("Release candidate / live\n")[1].split("\n\n")[0].split("\n");
  assert.deepEqual(block, ["candidate: cand-2", "live: live-1", "gate: waiting for CI green since 19:40", "stability: stable 3h"]);
});

test("release block with no candidate says unavailable and never falls back to the running terminal", () => {
  const text = promptRecap(sources({ release: () => ({ live: "live-1", candidate: "", reason: "no candidate", stability: "" }) }), NOW);
  assert.match(text, /candidate: unavailable from local state\nlive: live-1\ngate: no candidate/);
  assert.doesNotMatch(text.split("Release candidate / live\n")[1].split("\n\n")[0], /running|terminal/i);
});

test("release block with no release source at all is unavailable, not guessed", () => {
  const text = promptRecap(sources({ release: () => ({}) }), NOW);
  const block = text.split("Release candidate / live\n")[1].split("\n\n")[0];
  assert.equal(block, "candidate: unavailable from local state\nlive: unavailable from local state");
});

const { realPromptRecapSources } = await import("../../plugins/health/prompt-recap.ts");

test("plain Pi (no host release) is local-only: release is empty, no ps or live-link read", () => {
  const s = realPromptRecapSources({ events: { emit() {} } }, "/tmp");
  assert.deepEqual(s.release(), {});
});

test("the host release reader is passed through untouched", () => {
  const row = { live: "a", candidate: "b", reason: "r 19:40", stability: "s" };
  const s = realPromptRecapSources({ events: { emit() {} } }, "/tmp", { release: () => row });
  assert.equal(s.release(), row);
});

test("/prompt-recap shows the release the HealthHost injects", async () => {
  const { createJiti } = await import("jiti");
  const jiti = createJiti(import.meta.url);
  const { default: health } = await jiti.import("../../plugins/health/index.ts");
  const row = { live: "live-1", candidate: "cand-2", reason: "gate open since 19:40", stability: "stable 3h" };
  const handlers = {}, commands = {}, sent = [];
  const pi = {
    events: { emit: (name, part) => { if (name === "phi:host:health") Object.assign(part, { release: () => row, blockers: () => [], parts: () => ({}) }); }, on() {} },
    on: (n, f) => { handlers[n] = f; }, registerCommand: (n, o) => { commands[n] = o; }, registerTool() {}, registerMessageRenderer() {},
    sendMessage: m => sent.push(m),
  };
  health(pi, { now: () => new Date(2026, 10, 9, 12), log: () => {}, warned: { last: () => "", mark() {} } });
  await commands["prompt-recap"].handler("", { cwd: "/tmp" });
  assert.match(sent[0].content, /candidate: cand-2\nlive: live-1\ngate: gate open since 19:40\nstability: stable 3h/);
});

test("health reads the release records phi writes, and says the same as phi", async () => {
  const phi = await import("../../scripts/release-status.ts"), { releaseStatus } = await import("../../plugins/shared/release-status.ts");
  const home = mkdtempSync(join(tmpdir(), "release-status-"));
  const same = () => { const { held: _h, failed: _f, ...theirs } = phi.releaseStatus(home), ours = releaseStatus(home); assert.deepEqual(ours, theirs); return ours; };
  assert.deepEqual(same(), { live: "", candidate: "", reason: "", stability: "unknown" });
  mkdirSync(join(home, "releases/one"), { recursive: true });
  symlinkSync(join(home, "releases/one"), join(home, "live"));
  phi.recordCandidate(home, "one", "two", "checks running");
  phi.watchResult(home, "one", "stable");
  assert.deepEqual(same(), { live: "one", candidate: "two", reason: "checks running", stability: "stable" });
});
