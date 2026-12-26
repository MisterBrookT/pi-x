// @area tools @speed commit
// brook 12-14 (hub testing.md rule 8 and the pr row, "keep phi-personal's CI minutes low"): the PR job runs only the
// files the diff can affect (scripts/test-select.mjs). These cases run the runner; none reads its source or the workflows.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { runFiles } from "../../scripts/test-run.mjs";
import { affected } from "../../scripts/test-select.mjs";

const root = fileURLToPath(new URL("../..", import.meta.url));
const read = f => readFileSync(root + f, "utf8");

test("--affected --base picks the files the diff can affect", () => {
	const r = spawnSync(process.execPath, ["scripts/test.mjs", "--tier", "commit", "--affected", "--base", "HEAD", "--list-browser"], { cwd: root, encoding: "utf8", env: { ...process.env, CI: "" } });
	assert.equal(r.status, 0, r.stderr);
	assert.match(r.stdout, /affected: \d+ of \d+ files/);
});

// 2026-12-26: #108 changed the 4u post page; its test, which opens phi's page, was not picked and broke in the nightly.
test("a change to the 4u page picks the tests that open it, in CI and not in the quick local run", () => {
	const page = "tests/remote/web/flow-appearance-4u.test.mjs", tests = [page, "tests/remote/web/flow-keymap.test.mjs"], file = ["plugins/foryou/web/js/07a-timeline.ts"];
	assert.ok(existsSync(root + page) && existsSync(root + file[0]));
	const picked = (changed, o) => affected(changed, tests, { root, smoke: [], rev: new Map(), ...o }).files;
	assert.deepEqual(picked(file), [page]);
	assert.deepEqual(picked(file, { near: false, direct: true }), []);
	assert.deepEqual(picked(["plugins/foryou/db.ts"]), []);
});

// 2026-12-26: the nightly said flow-hub-runs failed once and passed alone, without its error, so nobody could find the cause.
test("a flaky file is printed with the error of its first run", async () => {
	const dir = mkdtempSync(join(tmpdir(), "flaky-")), file = join(dir, "once.test.mjs"), printed = [];
	writeFileSync(file, `import test from "node:test"; import { existsSync, writeFileSync } from "node:fs";
const ran = ${JSON.stringify(join(dir, "ran"))};
test("once", () => { if (!existsSync(ran)) { writeFileSync(ran, ""); throw new Error("the first run's error"); } });
`);
	const r = await runFiles([file], { cwd: root, log: join(dir, "timings.jsonl"), print: s => printed.push(s) });
	assert.deepEqual([r.ok, r.flaky, r.failed], [true, [file], []]);
	assert.match(printed.join("\n"), /FLAKY .*passed alone\n[^]*the first run's error/);
});

// tools 2026-12-27: "a failing random run must print its seed and the shortest order of steps. Fixed seeds in the PR job, new ones in the nightly."
test("a failed property test is printed with its seed and shortest case, also when its output is cut", async () => {
	const dir = mkdtempSync(join(tmpdir(), "seed-")), file = join(dir, "prop.test.mjs"), printed = [];
	writeFileSync(file, `import test from "node:test"; import { check, fc } from ${JSON.stringify(root + "tests/helpers/props.mjs")};
test("prop", () => check(fc.property(fc.integer({ min: 0, max: 99 }), n => { if (n > 4) throw new Error(Array.from({ length: 80 }, (_, i) => "line " + i).join("\\n")); })));
`);
	const r = await runFiles([file], { cwd: root, log: join(dir, "timings.jsonl"), print: s => printed.push(s), rerun: false });
	assert.deepEqual(r.failed, [file]);
	assert.match(printed.join("\n"), /\{ seed: \d+, path: .*Counterexample: \[5\]/);
});

test("the nightly takes a new seed for the property tests, or the one it is given; a PR keeps the fixed one", () => {
	const run = (tier, seed) => { const env = { ...process.env, CI: "1" }; delete env.PHI_FC_SEED; delete env.GITHUB_RUN_ID; delete env.NODE_TEST_CONTEXT; if (seed) env.PHI_FC_SEED = seed;
		return /PHI_FC_SEED=(\d+)/.exec(spawnSync(process.execPath, ["scripts/test.mjs", "--all", "--tier", tier, "--shard", "999/999"], { cwd: root, encoding: "utf8", env }).stdout)?.[1]; };
	assert.match(run("nightly"), /^\d+$/);
	assert.notEqual(run("nightly"), run("nightly"));
	assert.equal(run("nightly", "7"), "7");
	assert.equal(run("pr"), undefined);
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
	env.XPC_SERVICE_NAME = "dev.brook.phi-nightly"; // the Mac's night job lost its exception on 2026-12-26
	// An empty shard: were it not refused, no test would start.
	for (const a of [["--all"], ["--tier", "nightly"]]) { const r = run(...a, "--shard", "999/999"); assert.equal(r.status, 2, a.join(" ")); assert.match(r.stderr, /full run is nightly only/); }
	assert.equal(JSON.parse(read("package.json")).scripts.check, "node scripts/checks.mjs --changed");
	assert.match(read(".githooks/pre-commit"), /checks\.mjs --changed/);
});

// tools 2026-12-26: a Pi update's PR runs these tests in phi's CI, and "a file that skips itself on that PR must be named in the log".
test("PHI_SKIPS_FILE: every test is listed with why it skipped itself", async t => {
	const d = mkdtempSync(join(tmpdir(), "skips-")), list = join(d, "seen"), was = process.env.PHI_SKIPS_FILE;
	t.after(() => { if (was === undefined) delete process.env.PHI_SKIPS_FILE; else process.env.PHI_SKIPS_FILE = was; });
	writeFileSync(join(d, "a.test.mjs"), 'import test from "node:test"; test("ran", () => {}); test("no java", { skip: "needs java" }, () => {});');
	process.env.PHI_SKIPS_FILE = list;
	const r = await runFiles(["a.test.mjs"], { cwd: d, log: join(d, "log"), print: () => {}, freeMb: () => Infinity });
	assert.equal(r.ok, true);
	assert.deepEqual(readFileSync(list, "utf8").trim().split("\n").map(l => { const { name, skip } = JSON.parse(l); return [name, skip]; }), [["ran", undefined], ["no java", "needs java"]]);
});
