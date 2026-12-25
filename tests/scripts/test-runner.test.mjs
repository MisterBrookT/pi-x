// @area tools @speed commit
// brook 12-14 (hub testing.md rule 8 and the pr row, "keep phi-personal's CI minutes low"): the PR job runs only the
// files the diff can affect (scripts/test-select.mjs). These cases run the runner; none reads its source or the workflows.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../..", import.meta.url));
const read = f => readFileSync(root + f, "utf8");

test("--affected --base picks the files the diff can affect", () => {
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
