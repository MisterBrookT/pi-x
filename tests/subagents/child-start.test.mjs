// @area job/subagents @speed commit
// 2026-12-25: the steer test failed at 20 s when a child only started slowly. Rule (agreed with tools): wait 90 s for a child's
// first request, fail at once when its runner died, and log each wait.
// @passes-on-base the 7-night trend is removed: only the Mac's full night run fed it, and that run is gone (2026-12-26)
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { childStart, START_WAIT_MS } from "../helpers/child-start.mjs";

const dir = mkdtempSync(join(tmpdir(), "child-start-")), rows = f => readFileSync(f, "utf8").trim().split("\n").map(l => JSON.parse(l));
let n = 0; const file = () => join(dir, `t${n++}.jsonl`);
const runner = () => spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });

test("a runner that is killed fails the wait at once, not after 90 s", async () => {
	const p = runner(), log = file(), t0 = Date.now(); setTimeout(() => p.kill("SIGKILL"), 200);
	await assert.rejects(childStart("start", () => false, () => ({ pid: p.pid, state: "running" }), { log }), /runner \(pid \d+, state running\) ended/);
	assert.ok(Date.now() - t0 < START_WAIT_MS / 10); assert.equal(rows(log)[0].ok, false);
});

test("a first request counts also when the runner has ended since; its row has the time, load and free memory", async t => {
	const p = runner(), log = file(); t.after(() => p.kill());
	let asked = false; setTimeout(() => { asked = true; p.kill("SIGKILL"); }, 200);
	assert.ok(await childStart("resume", () => asked, () => ({ pid: p.pid, state: "running" }), { log }) >= 150);
	const [r] = rows(log); assert.equal(r.name, "subagent resume"); assert.equal(r.ok, true); assert.ok(r.ms >= 150); assert.equal(typeof r.load, "number"); assert.ok(r.freeMb > 0);
});

test("no request in time fails and names slow starts", async () => {
	await assert.rejects(childStart("start", () => false, () => undefined, { waitMs: 100, log: file() }), /no first request in 0\.1 s \(slow starts are a known problem/);
});
