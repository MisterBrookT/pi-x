// @area job/subagents @speed commit
// 2026-12-25: the steer test failed at 20 s when a child only started slowly. Rule (agreed with tools): wait 90 s for a child's
// first request, fail at once when its runner died, log each wait, and be red when the 7-night median is over 20 s.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { childStart, startTrend, START_WAIT_MS } from "../helpers/child-start.mjs";

const dir = mkdtempSync(join(tmpdir(), "child-start-")), rows = f => readFileSync(f, "utf8").trim().split("\n").map(l => JSON.parse(l));
let n = 0; const file = () => join(dir, `t${n++}.jsonl`);
const runner = () => spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });

test("a runner that is killed fails the wait at once, not after 90 s", async () => {
	const p = runner(), log = file(), t0 = Date.now(); setTimeout(() => p.kill("SIGKILL"), 200);
	await assert.rejects(childStart("start", () => false, () => ({ pid: p.pid, state: "running" }), { log, night: false }), /runner \(pid \d+, state running\) ended/);
	assert.ok(Date.now() - t0 < START_WAIT_MS / 10); assert.equal(rows(log)[0].ok, false);
});

test("a first request counts also when the runner has ended since; its row has the time, load and free memory", async t => {
	const p = runner(), log = file(); t.after(() => p.kill());
	let asked = false; setTimeout(() => { asked = true; p.kill("SIGKILL"); }, 200);
	assert.ok(await childStart("resume", () => asked, () => ({ pid: p.pid, state: "running" }), { log, night: true }) >= 150);
	const [r] = rows(log); assert.equal(r.name, "subagent resume"); assert.equal(r.ok, true); assert.equal(r.night, true); assert.ok(r.ms >= 150); assert.equal(typeof r.load, "number"); assert.ok(r.freeMb > 0);
});

test("no request in time fails and names slow starts", async () => {
	await assert.rejects(childStart("start", () => false, () => undefined, { waitMs: 100, log: file(), night: false }), /no first request in 0\.1 s \(slow starts are a known problem/);
});

test("the trend: red from 7 nights with a median over 20 s; runs by hand and the other kind do not count", () => {
	const log = file(), night = (d, ms, o = {}) => ({ at: `2026-12-${String(d).padStart(2, "0")}T20:00:00Z`, name: "subagent start", ms, ok: true, night: true, ...o });
	const trend = (list, kind = "start") => { writeFileSync(log, `${list.map(r => JSON.stringify(r)).join("\n")}\n`); return startTrend(kind, log); };
	const slow = [1, 2, 3, 4].map(d => night(d, 30_000)), ok = [5, 6, 7].map(d => night(d, 5_000));
	assert.equal(trend([...slow, ...ok]).red, true); assert.match(trend([...slow, ...ok]).text, /median 30\.0 s.*known problem/);
	assert.equal(trend([...slow.slice(1), ...ok, night(8, 5_000)]).red, false, "3 slow of 7");
	assert.equal(trend([...slow, ...ok.slice(1)]).red, false, "6 nights only print"); assert.match(trend(slow).text, /4 of 7 nights/);
	assert.equal(trend([...slow, ...ok].map(r => ({ ...r, night: false }))).red, false); assert.equal(trend([...slow, ...ok], "resume").red, false);
	assert.equal(startTrend("start", join(dir, "none")).red, false);
});
