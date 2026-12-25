// @area tools @speed commit
// tools 2026-12-25: pi-x runs its own night, without phi. Rule: a night that could not run is red and says so, never green or missing.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { night, readResult } from "../../scripts/nightly.mjs";

const ok = "[test] 9 files (tier nightly, browser)\n[test] ok: 9 files; flaky (passed alone): tests/c.test.mjs", red = "[test] FAIL: 9 files; failed: tests/a.test.mjs, tests/b.test.mjs; flaky (passed alone): tests/c.test.mjs";
async function run(over = {}) {
	const saved = []; let cleaned = 0;
	const row = await night({ now: () => "2026-12-26T05:30:00Z", load: () => ({ lastGreen: "old" }), save: r => saved.push(r), log() {}, phiRuns: () => false, sleep: async () => {}, prepare: () => "new", quarantined: () => [], suite: () => ({ code: 0, out: ok }), failsAlone: () => true, cleanup: () => { cleaned++; }, ...over });
	assert.deepEqual(saved, [row]); assert.equal(cleaned, 1); return row;
}

test("the runner's last line is read", () => {
	assert.deepEqual(readResult(red), { files: 9, failed: ["tests/a.test.mjs", "tests/b.test.mjs"], flaky: ["tests/c.test.mjs"] });
	assert.equal(readResult("[test] 9 files (tier nightly)"), undefined);
});

test("green moves the last green commit; red names its files and keeps it", async () => {
	const g = await run(); assert.deepEqual([g.ok, g.lastGreen, g.files, g.flaky], [true, "new", 9, ["tests/c.test.mjs"]]);
	const r = await run({ suite: () => ({ code: 1, out: red }) }); assert.deepEqual([r.ok, r.lastGreen, r.breaks], [false, "old", ["tests/a.test.mjs", "tests/b.test.mjs"]]);
});

test("a quarantined file that passes alone does not make it red; one that keeps failing does", async () => {
	const q = { quarantined: () => ["tests/a.test.mjs", "tests/b.test.mjs"], suite: () => ({ code: 1, out: red }) };
	const flaky = await run({ ...q, failsAlone: () => false }); assert.equal(flaky.ok, true); assert.equal(flaky.known.length, 2);
	assert.deepEqual((await run({ ...q, failsAlone: f => f.includes("/b") })).breaks, ["tests/b.test.mjs"]);
});

test("no clone, a cut run, no files, or an exit code without a failed file: red, with the reason", async () => {
	for (const over of [{ prepare: () => { throw new Error("offline"); } }, { suite: () => ({ code: "SIGTERM", out: "[test] 9 files" }) }, { suite: () => ({ code: 0, out: "[test] ok: 0 files" }) }, { suite: () => ({ code: 1, out: ok }) }]) {
		const r = await run(over); assert.equal(r.ok, false); assert.match(r.text, /^did not run: /); assert.equal(r.lastGreen, "old");
	}
});

test("it starts after phi's night run; when that does not end, nothing runs and the night is red", async () => {
	let left = 3; const did = [];
	const g = await run({ phiRuns: () => left-- > 0, sleep: async () => did.push("wait"), prepare: () => { did.push("run"); return "new"; } });
	assert.equal(g.ok, true); assert.deepEqual(did, ["wait", "wait", "wait", "run"]);
	let waited = 0;
	const r = await run({ phiRuns: () => true, sleep: async ms => { waited += ms; }, prepare: () => assert.fail("the suite must not start") });
	assert.match(r.text, /^did not run: phi's night run was still going after 30 min/); assert.equal(waited, 1_800_000);
});

test("started by hand it refuses: the whole suite is for the night job", () => {
	const env = { ...process.env }; delete env.XPC_SERVICE_NAME;
	const r = spawnSync(process.execPath, [new URL("../../scripts/nightly.mjs", import.meta.url).pathname], { encoding: "utf8", env }); assert.equal(r.status, 2); assert.match(r.stderr, /nightly only/);
});
