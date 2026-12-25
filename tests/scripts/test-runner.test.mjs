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
	for (const part of ["own", "phi"]) assert.match(y, new RegExp(`scripts/test\\.mjs --${part} --tier pr --browser --shard [^\\n]*--affected --base`));
	assert.match(y, /if: steps\.sel\.outputs\.browser != '0'\n\s+run: npx playwright install/);
	assert.match(y, /scripts\/quarantine\.mjs --pr [^\n]*--workflow test\.yml/);
	assert.ok(Array.isArray(JSON.parse(read("tests/quarantine.json")).files));
});

// brook 2026-12-16 ("a normal PR's required CI check finishes under 3 min"): a package file change (a foundation) ran
// all 291 files in one job, 7-9 min (runs 49726073565, 49545910017, 49465007765). The tests split 3 ways by --shard;
// one aggregate job keeps the required check name `test`.
test("CI: 3 test shards in parallel, one aggregate `test` check", () => {
	const y = read(".github/workflows/test.yml");
	assert.match(y, /shard: \[1\/3, 2\/3, 3\/3\]/);
	assert.match(y, /scripts\/test\.mjs --own --tier pr --browser --shard \$\{\{ matrix\.shard \}\}/);
	assert.match(y, /\n  test:\n\s+name: test\n\s+if: always\(\)\n\s+needs: \[shard, phi\]/);
	assert.match(read("scripts/test.mjs"), /shardOf\(pick, /);
});

test("the runner reuses the base's runFiles with the gate's policy", () => {
	const s = read("scripts/test.mjs");
	assert.doesNotMatch(s, /failsOnBase/, "a detached checkout lacks the linked host and cannot prove main is broken");
	assert.match(s, /rerun: f => !own\.has\(f\)/, "a test file the PR changed must pass; others rerun once");
	assert.match(s, /nonBlocking: ci && tier !== "nightly" \? q\.filter/);
	const r = spawnSync(process.execPath, ["scripts/test.mjs", "--tier", "commit", "--affected", "--base", "HEAD", "--list-browser"], { cwd: root, encoding: "utf8", env: { ...process.env, CI: "" } });
	assert.equal(r.status, 0, r.stderr);
	assert.match(r.stdout, /affected: \d+ of \d+ files/);
});

// brook 2026-12-21 (dev-loop): workers ran the whole tier locally (6-11 min, 35-45% of runs) and the pre-commit ran the
// four checks over the whole repo (~40 s). Rule: `npm test` = the files the branch can affect; an unfiltered run is the
// nightly's (CI passes --base); `npm run check` and the hook pass --changed.
test("local: npm test runs the affected files, an unfiltered run is refused, checks are scoped", () => {
	const env = { ...process.env, CI: "" }; delete env.XPC_SERVICE_NAME; delete env.NODE_TEST_CONTEXT;
	const run = (...a) => spawnSync(process.execPath, ["scripts/test.mjs", ...a], { cwd: root, encoding: "utf8", env });
	const d = run("--list-browser");
	assert.equal(d.status, 0, d.stderr);
	assert.match(d.stdout, /affected: \d+ of \d+ files/);
	assert.equal(d.stdout.trim().split("\n").at(-1), "0", "no browser file by default");
	for (const a of [["--all"], ["--tier", "nightly"]]) { const r = run(...a); assert.equal(r.status, 2, a.join(" ")); assert.match(r.stderr, /full run is nightly only/); }
	assert.equal(JSON.parse(read("package.json")).scripts.check, "node scripts/checks.mjs --changed");
	assert.match(read(".githooks/pre-commit"), /checks\.mjs --changed/);
});

// brook 2026-12-21 (dev-loop): a cache saved on a PR ref is never shared with another PR, so every shard ran npm ci and
// playwright install. Rule: cache.yml saves both on main under the same keys test.yml restores.
test("CI: main warms the caches the PR shards restore", () => {
	const w = read(".github/workflows/cache.yml"), t = read(".github/workflows/test.yml");
	assert.match(w, /push:\n\s+branches: \[main\]/);
	for (const k of ["nm-${{ runner.os }}-node24-${{ hashFiles('package-lock.json') }}", "playwright-${{ runner.os }}-${{ hashFiles('package-lock.json') }}"]) { assert.ok(w.includes(k), k); assert.ok(t.includes(k), k); }
	assert.doesNotMatch(w, /scripts\/test\.mjs/, "no tests in the cache job");
});

// brook 2026-12-21 (via tools): "npm test on the Mac takes <= 10 s for a normal change ... anything that starts a browser,
// a hub, a Pi or tmux is CI-only; keep one explicit command for the slow affected ones." Rule: plain `npm test` = direct
// importers/namers, then the base's test-fast pick; `npm run test:slow` = the rest under the heavy lock; CI unchanged.
test("local: npm test is the fast pick of direct importers; test:slow runs the rest under the heavy lock", () => {
	const s = read("scripts/test.mjs");
	assert.match(s, /\.\.\.\(fastOnly \? \{ near: false, direct: true \} : \{\}\)/);
	assert.match(s, /pick = slow \? \[\.\.\.p\.left\.keys\(\)\] : p\.fast/);
	assert.match(s, /slow \|\| browser \|\| pick\.some\(usesBrowser\).*await heavyLock\(/);
	assert.equal(JSON.parse(read("package.json")).scripts["test:slow"], "node scripts/test.mjs --slow");
});

// Pushes to one PR each queued a full 3-shard run. A newer run for the same PR cancels the older one; another PR's run is
// not in that group, and a dispatched run (the quarantine PRs' `test` status) keeps its own group by run id.
test("CI: one run per PR at a time, other PRs and dispatched runs unaffected", () => {
	const y = read(".github/workflows/test.yml");
	assert.match(y, /\non:\n\s+pull_request:\n\s+workflow_dispatch:/);
	assert.match(y, /\nconcurrency:\n {2}group: \$\{\{ github\.workflow \}\}-\$\{\{ github\.event_name \}\}-\$\{\{ github\.event\.pull_request\.number \|\| github\.run_id \}\}\n {2}cancel-in-progress: true\n/);
});
