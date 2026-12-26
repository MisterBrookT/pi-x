// @area tools @speed commit
// brook 2026-12-26: "Move pi-x's nightly full test suite from the Mac to a scheduled GitHub workflow." The night's last job
// (scripts/nightly.mjs) makes one result of all shards. Rule: a part that gave no result is red and says so, never green or missing.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { mergeNight, readShards } from "../../scripts/nightly.mjs";
import { openNightPr } from "../../scripts/quarantine.mjs";

const root = fileURLToPath(new URL("../..", import.meta.url));
const A = "tests/a.test.mjs", B = "tests/b.test.mjs", C = "tests/c.test.mjs";
const shard = (o = {}) => ({ files: 5, failed: [], flaky: [], ...o }), fine = { shard: { result: "success", outputs: {} }, checks: { result: "success", outputs: { typed: "success" } } };
const night = (shards, o = {}) => mergeNight({ sha: "abc", at: "2026-12-26T20:00:00.000Z", shards, needs: fine, quarantined: [], ...o });
const failed = { ...fine, shard: { result: "failure", outputs: {} } };

test("green: every shard's files are counted; a file that passed alone is flaky, not red", () => {
	assert.deepEqual(night({ "own-1": shard({ flaky: [C] }), mac: shard({ files: 2 }) }), { sha: "abc", at: "2026-12-26T20:00:00.000Z", ok: true, files: 7, breaks: [], flaky: [C], known: [], problem: "" });
});

// tools 2026-12-27: "The nightly's new seed must be in nightly.json and in the issue, so a red night can be replayed."
test("the property tests' seed is in the night, also when a shard gave no result", () => {
	assert.equal(night({ "own-1": undefined, "own-2": shard({ seed: 7 }), mac: shard({ seed: 7 }) }).seed, 7);
	assert.equal("seed" in night({ "own-1": shard() }), false);
});

test("a break is red and named; a quarantined file that failed is known, with its date, and not red", () => {
	const n = night({ "own-1": shard({ failed: [B] }), "phi-1": shard({ failed: [A], flaky: [C] }) }, { quarantined: [{ file: A, at: "2026-12-20" }, { file: C, at: "2026-12-21" }] });
	assert.deepEqual([n.ok, n.breaks, n.known, n.flaky, n.problem], [false, [B], [{ file: A, at: "2026-12-20" }, { file: C, at: "2026-12-21" }], [], ""]);
	assert.equal(night({ "own-1": shard({ failed: [A] }) }, { quarantined: [{ file: A, at: "2026-12-20" }] }).ok, true);
});

test("a shard without a result, with 0 files, or a failed check is a problem that names it, next to the breaks", () => {
	const n = night({ "own-1": shard({ failed: [B] }), "own-2": undefined, mac: shard({ files: 0 }) }, { needs: { shard: { result: "failure" }, checks: { result: "failure", outputs: { typed: "failure", standalone: "success" } } } });
	assert.deepEqual([n.ok, n.breaks], [false, [B]]);
	assert.equal(n.problem, "own-2 ended without a result; mac ran 0 files; checks failed: typed");
});

test("a job that failed with nothing to show for it is a problem too", () => {
	assert.equal(night({ "own-1": shard() }, { needs: failed }).problem, "job shard ended: failure");
	assert.equal(night({ "own-1": shard() }, { needs: { ...fine, checks: { result: "cancelled", outputs: {} } } }).problem, "job checks ended: cancelled");
});

test("results are read by shard name; a missing or broken file is no result", () => {
	const dir = mkdtempSync(join(tmpdir(), "night-"));
	for (const [n, text] of [["own-1", JSON.stringify(shard())], ["own-2", "{"]]) { mkdirSync(join(dir, `result-${n}`)); writeFileSync(join(dir, `result-${n}`, "result.json"), text); }
	assert.deepEqual(readShards(dir, ["own-1", "own-2", "mac"]), { "own-1": shard(), "own-2": undefined, mac: undefined });
});

test("the workflow: the last job expects exactly the shards that run, and every flag the runner knows", () => {
	const wf = parse(readFileSync(join(root, ".github/workflows/nightly.yml"), "utf8")), { shard: s, checks, night: last } = wf.jobs, parts = s.strategy.matrix.include;
	assert.deepEqual([wf.name, wf.on.schedule[0].cron, "workflow_dispatch" in wf.on], ["nightly", "43 19 * * *", true]);
	const cmd = last.steps.find(x => x.run?.includes("scripts/nightly.mjs")).run;
	assert.deepEqual(cmd.trim().split(/\s+/).slice(4), parts.map(p => p.name));
	assert.deepEqual(parts.map(p => [p.args, p.os, !!p.phi]), [...[1, 2, 3].map(i => [`--own --shard ${i}/3`, "ubuntu-latest", false]), ...[1, 2].map(i => [`--phi --shard ${i}/2`, "ubuntu-latest", true]), ["--mac", "macos-latest", true]]);
	assert.deepEqual([last.if, last.needs], ["always()", ["shard", "checks"]]);
	for (const c of ["npm run test:standalone", "node scripts/checks.mjs", "node scripts/checks.mjs eslint-typed"]) assert.ok(checks.steps.some(x => x.run === c), c);
	for (const out of Object.values(checks.outputs)) assert.ok(checks.steps.some(x => out.includes(`steps.${x.id}.outcome`)), out);
});

test("--mac picks the @mac files and only those", () => {
	const env = { ...process.env, CI: "1" }; delete env.NODE_TEST_CONTEXT;
	const list = (...a) => { const r = spawnSync(process.execPath, ["scripts/test.mjs", "--tier", "nightly", "--browser", "--list", ...a], { cwd: root, encoding: "utf8", env }); assert.equal(r.status, 0, r.stderr); return r.stdout.split("\n").filter(l => l.startsWith("tests/")); };
	const mac = list("--mac"), isMac = f => /@mac\b/.test(readFileSync(join(root, f), "utf8").split("\n")[0]);
	assert.ok(mac.length && mac.every(isMac));
	assert.deepEqual(list().filter(isMac), process.platform === "darwin" ? mac : [], "elsewhere they are left to the macOS job");
});

// phi 2026-12-26: four tests skipped themselves on Linux in files without the tag, so no GitHub job ever ran them.
/** Does a test in `code` leave itself out off macOS (skip:, t.skip or a return)? */
const leavesLinux = code => {
	const names = [...code.matchAll(/\b(\w+) = process\.platform === "darwin"/g)].map(m => `!${m[1]}\\b`), off = `(?:process\\.platform !== "darwin"${names.map(n => `|${n}`).join("")})`;
	return new RegExp(`skip: ${off}|if \\(${off}\\) (?:return\\b|\\w+\\.skip\\()`).test(code);
};
test("a test that skips itself off macOS is in an @mac file, else no job runs it", () => {
	for (const c of ['{ skip: process.platform !== "darwin" }', 'const a = 1, mac = process.platform === "darwin"; test("x", { skip: !mac && "why" }', 'if (process.platform !== "darwin") return;', 'if (process.platform !== "darwin") t.skip("x")']) assert.ok(leavesLinux(c), c);
	for (const c of ['if (process.platform !== "darwin") writeFileSync(f, "x")', 'process.platform === "darwin" ? a : b']) assert.ok(!leavesLinux(c), c);
	const files = readdirSync(join(root, "tests"), { recursive: true }).map(String).filter(f => f.endsWith(".test.mjs") && f !== "scripts/nightly.test.mjs");
	const untagged = files.filter(f => { const code = readFileSync(join(root, "tests", f), "utf8"); return leavesLinux(code) && !/@mac\b/.test(code.split("\n")[0]); });
	assert.deepEqual(untagged, [], "move that test into a small file with @mac on its first line");
});

test("--result writes the run as JSON", () => {
	const dir = mkdtempSync(join(tmpdir(), "result-")), out = join(dir, "r.json"), env = { ...process.env, CI: "1", PHI_TIMINGS: join(dir, "t.jsonl") }; delete env.NODE_TEST_CONTEXT;
	const r = spawnSync(process.execPath, ["scripts/test.mjs", "tests/health/mac-names.test.mjs", "--result", out], { cwd: root, encoding: "utf8", env });
	assert.equal(r.status, 0, r.stdout + r.stderr); assert.deepEqual(JSON.parse(readFileSync(out, "utf8")), { files: 1, failed: [], flaky: [] });
});

/** A checkout with a quarantine list, and git and gh recorded. */
function repo(files, prs = []) {
	const dir = mkdtempSync(join(tmpdir(), "quarantine-")), calls = []; mkdirSync(join(dir, "tests"));
	for (const f of [A, B, C]) writeFileSync(join(dir, f), "");
	writeFileSync(join(dir, "tests/quarantine.json"), JSON.stringify({ files }));
	const run = (cmd, a) => { calls.push([cmd, ...a].join(" ")); return a[1] === "list" ? JSON.stringify(prs) : a[1] === "create" ? "https://pr/1" : ""; };
	return { calls, open: o => openNightPr({ at: "2026-12-26", flaky: [], failed: [], count: true, ...o }, { root: dir, workflow: "test.yml", run, log() {} }), list: () => JSON.parse(readFileSync(join(dir, "tests/quarantine.json"), "utf8")).files };
}

test("quarantine: one PR adds tonight's flaky files, counts green nights and lets a file out after 3", () => {
	const r = repo([{ file: A, at: "x", green: 2 }, { file: B, at: "x", green: 2 }]);
	assert.equal(r.open({ flaky: [C], failed: [B] }), "https://pr/1");
	assert.deepEqual(r.list().map(f => [f.file, f.green]), [[B, 0], [C, 0]], "a file flaky tonight has no green night yet");
	assert.ok(r.calls.includes("gh workflow run test.yml --ref quarantine/night")); assert.ok(r.calls.includes("gh pr merge https://pr/1 --auto --squash"));
});

test("quarantine: nothing changed = no PR; a night that does not count moves no green night; last night's open PR is replaced", () => {
	const none = repo([]); assert.equal(none.open(), ""); assert.ok(!none.calls.some(c => /push|pr create/.test(c)));
	const uncounted = repo([{ file: A, at: "x", green: 2 }]); assert.equal(uncounted.open({ count: false }), ""); assert.equal(uncounted.list()[0].green, 2);
	const again = repo([{ file: A, at: "x", green: 1 }], [{ url: "https://pr/0", headRefName: "quarantine/night", title: "" }, { url: "https://pr/9", headRefName: "quarantine/c", title: `tests: quarantine ${C}` }]);
	assert.equal(again.open({ flaky: [C] }), "https://pr/1");
	assert.ok(again.calls.some(c => c.startsWith("gh pr close https://pr/0"))); assert.deepEqual(again.list().map(f => f.file), [A], "the gate's own open PR adds the other one");
});
