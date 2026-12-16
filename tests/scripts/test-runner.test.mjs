// @area tools @speed commit
// brook 12-14 (hub testing.md rule 8 and the pr row, "keep phi-personal's CI minutes low"): the PR job runs only the
// files the diff can affect (the base's scripts/test-select.mjs) and installs Playwright only when one of them needs a
// browser; a failing file the PR did not change is rerun once and a pass is quarantined (the base's scripts/quarantine.mjs)
// instead of blocking; quarantined files run non-blocking.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../..", import.meta.url));
const read = f => readFileSync(root + f, "utf8");

test("CI: affected files only, Playwright on demand, flaky files quarantined", () => {
	const y = read(".github/workflows/test.yml");
	assert.match(y, /scripts\/test\.mjs --tier pr --browser --shard [^\n]*--affected --base/);
	assert.match(y, /if: steps\.sel\.outputs\.browser != '0'\n\s+run: npx playwright install/);
	assert.match(y, /scripts\/quarantine\.mjs --pr [^\n]*--workflow test\.yml/);
	assert.ok(Array.isArray(JSON.parse(read("tests/quarantine.json")).files));
});

// brook 2026-12-16 ("a normal PR's required CI check finishes under 3 min"): a pin bump (package files = a foundation) ran
// all 291 files in one job, 7-9 min (runs 49726073565, 49545910017, 49465007765). The tests split 3 ways by --shard;
// one aggregate job keeps the required check name `test`.
test("CI: 3 test shards in parallel, one aggregate `test` check", () => {
	const y = read(".github/workflows/test.yml");
	assert.match(y, /shard: \[1\/3, 2\/3, 3\/3\]/);
	assert.match(y, /scripts\/test\.mjs --tier pr --browser --shard \$\{\{ matrix\.shard \}\}/);
	assert.match(y, /\n  test:\n\s+name: test\n\s+if: always\(\)\n\s+needs: \[shard\]/);
	assert.match(read("scripts/test.mjs"), /shardOf\(pick, /);
});

test("the runner reuses the base's runFiles with the gate's policy", () => {
	const s = read("scripts/test.mjs");
	assert.match(s, /rerun: f => !own\.has\(f\)/, "a test file the PR changed must pass; others rerun once");
	assert.match(s, /nonBlocking: ci && tier !== "nightly" \? q\.filter/);
	const r = spawnSync(process.execPath, ["scripts/test.mjs", "--tier", "commit", "--affected", "--base", "HEAD", "--list-browser"], { cwd: root, encoding: "utf8", env: { ...process.env, CI: "" } });
	assert.equal(r.status, 0, r.stderr);
	assert.match(r.stdout, /affected: \d+ of \d+ files/);
});
