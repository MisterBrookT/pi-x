// @area job/subagents @speed pr
// tools and phi 2026-12-26 (jobs that outlive a crash): what is on disk decides, unsure means touch nothing, and nothing lost is called completed.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claimJob, leftText, followJob, markTold, ownerOf, prepareJob, startJob, stateOf, stopJob } from "../../plugins/job/disk.ts";
import { leftJobs } from "../../plugins/job/left.ts";

/** The Pi that started it is gone (here: this process). */
const orphan = dir => writeFileSync(join(dir, "owner"), "1 5");
const nap = ms => new Promise(r => setTimeout(r, ms)), node = `'${process.execPath}'`;
const until = async ok => { for (let i = 0; i < 400; i++) { if (ok()) return; await nap(20); } throw new Error("timed out"); };
const root = () => mkdtempSync(join(tmpdir(), "disk-"));
const start = (command, o = {}) => { const dir = join(o.root ?? root(), "s1", o.id ?? "1-a"); startJob(dir, { id: "1", command, cwd: tmpdir(), started: Date.now(), session: "kairos", ...o.job }); return dir; };
const follow = async (dir, signal) => { let out = ""; try { return { ...await followJob(dir, { onData: d => { out += d; }, signal }), out }; } catch (e) { return { error: e.message, out }; } };
const pidOf = async dir => { await until(() => existsSync(join(dir, "pid"))); return Number(readFileSync(join(dir, "pid"), "utf8").split(" ")[0]); };
const members = pid => execFileSync("ps", ["-A", "-o", "pgid=,stat="], { encoding: "utf8" }).split("\n").filter(l => { const [g, s] = l.trim().split(/\s+/); return Number(g) === pid && !s.startsWith("Z"); }).length;

test("output, exit code and time limit; only brook can read the files", async () => {
	const dir = start("echo hi; echo err >&2; exit 3"), r = await follow(dir);
	assert.deepEqual([r.exitCode, r.out], [3, "hi\nerr\n"]);
	for (const [f, mode] of [["", 0o700], ["log", 0o600], ["job.json", 0o600]]) assert.equal(statSync(join(dir, f)).mode & 0o777, mode, f);
	assert.deepEqual(await follow(start("echo x; sleep 30", { job: { timeout: 1 } })), { error: "timeout:1", out: "x\n" });
	assert.equal((await follow(start("echo x", { job: { cwd: "/no/such/folder" } }))).exitCode, 127);
});

test("a shell that was killed is lost, never completed; a reused pid is not the job", async () => {
	const dir = start("echo half; sleep 30"), pid = await pidOf(dir); await until(() => readFileSync(join(dir, "log"), "utf8"));
	process.kill(-pid, "SIGKILL"); const r = await follow(dir);
	assert.equal(r.exitCode, null); assert.match(r.out, /half\n[^]*lost/); assert.equal(leftText(dir), undefined, "nothing of it runs");
	// tools 2026-12-26: parts that run on are named, not silent.
	const half = start("sleep 30 & sleep 31"), sh = await pidOf(half); await until(() => members(sh) > 2);
	process.kill(sh, "SIGKILL"); assert.equal((await follow(half)).exitCode, null); assert.match(leftText(half), /^Not stopped, may still run: pid \d+(, \d+)*$/);
	for (const pid of leftText(half).match(/\d+/g)) assert.doesNotThrow(() => process.kill(Number(pid), 0)); process.kill(-sh, "SIGKILL");
	const other = spawn("sleep", ["30"], { detached: true }), old = start("exit 0"); await follow(old);
	try {
		writeFileSync(join(old, "pid"), `${other.pid} Mon Jan  1 00:00:00 2024\n`); execFileSync("rm", [join(old, "exit")]);
		assert.deepEqual(stateOf(old), { is: "lost" }); assert.deepEqual(stopJob(old), [other.pid], "left alone and named"); assert.equal(members(other.pid), 1);
	} finally { other.kill("SIGKILL"); }
});

test("stop ends the whole group, also a child left behind; a job started inside a job is not taken for it", async () => {
	const dir = start("sleep 30 & sleep 31"), pid = await pidOf(dir), c = new AbortController(), f = follow(dir, c.signal); await nap(100); c.abort();
	assert.equal((await f).error, "aborted"); await until(() => members(pid) === 0); assert.deepEqual(stateOf(dir), { is: "stopped", why: "stopped" });
	const kid = `${node} -e 'setTimeout(()=>{},30000)'`;
	const left = start(`${kid} & sleep 0.3`), g = await pidOf(left); await follow(left); await until(() => members(g) === 1);
	assert.deepEqual(stopJob(left), []); await until(() => members(g) === 0);
	// Same group, but the process left carries another job's mark.
	const outer = start(`PIX_JOB=s1/2-b ${kid} & sleep 0.3`), o = await pidOf(outer); await follow(outer); await until(() => members(o) === 1);
	assert.equal(stopJob(outer).length, 1); await nap(100); assert.equal(members(o), 1); process.kill(-o, "SIGKILL");
});

// phi's review of #144: with `ps` off the PATH once, a running job was called lost and a living owner dead.
test("ps cannot run: nothing is known, so the job is not lost, its owner not dead and nothing is stopped", async () => {
	const dir = start("sleep 30"), pid = await pidOf(dir), was = process.env.PATH, other = spawn("sleep", ["30"]);
	try {
		process.env.PATH = "/nope"; assert.deepEqual(stateOf(dir), { is: "running" }); assert.equal(stopJob(dir), undefined); assert.equal(existsSync(join(dir, "ended")), false);
		writeFileSync(join(dir, "owner"), `${other.pid} ${Date.now()}`); assert.equal(ownerOf(dir), other.pid); assert.equal(claimJob(dir), undefined);
	} finally { process.env.PATH = was; }
	assert.equal(members(pid) > 0, true); assert.equal(claimJob(dir), false); other.kill("SIGKILL"); await until(() => claimJob(dir) === true);
	assert.deepEqual(stopJob(dir), []); await until(() => members(pid) === 0);
});

test("two that ask at once: one follows the job; a dead owner's job is free", async () => {
	const dir = start("exit 0"); await follow(dir); assert.equal(ownerOf(dir), process.pid); orphan(dir);
	const url = JSON.stringify(new URL("../../plugins/job/disk.ts", import.meta.url).href), at = Date.now() + 1500;
	const code = `const { claimJob } = await import(${url}); while (Date.now() < ${at}); console.log(claimJob(${JSON.stringify(dir)})); setTimeout(() => {}, 1500);`;
	const ask = () => new Promise(r => { const p = spawn(process.execPath, ["--no-warnings", "--input-type=module", "-e", code], { env: process.env, stdio: ["ignore", "pipe", "inherit"] }); let s = ""; p.stdout.on("data", d => { s += d; }); p.on("exit", () => r(s.trim())); });
	assert.deepEqual((await Promise.all([ask(), ask(), ask()])).sort(), ["false", "false", "true"]);
	assert.equal(claimJob(dir), true, "all three are gone");
});

// An update restarts Pi in place (execve): same pid, but Node's clock starts again, so the owner looked dead and its job free to take.
test("a Pi restarted in place still owns its jobs", { skip: typeof process.execve !== "function" }, async () => {
	const dir = start("sleep 30"), url = JSON.stringify(new URL("../../plugins/job/disk.ts", import.meta.url).href); await pidOf(dir); orphan(dir);
	const again = `const { claimJob } = await import(${url}); console.log(claimJob(${JSON.stringify(dir)})); setInterval(() => {}, 1000);`;
	const code = `setTimeout(() => process.execve(process.execPath, [process.execPath, "--no-warnings", "--input-type=module", "-e", ${JSON.stringify(again)}], process.env), 4000);`;
	const p = spawn(process.execPath, ["--no-warnings", "-e", code], { stdio: ["ignore", "pipe", "inherit"] });
	try {
		assert.equal(String(await new Promise(r => p.stdout.once("data", r))).trim(), "true");
		assert.equal(ownerOf(dir), p.pid); assert.equal(claimJob(dir), false);
	} finally { p.kill("SIGKILL"); stopJob(dir); }
});

test("a log over the limit is cut to its end, and the follower goes on", async () => {
	const dir = start(`${node} -e 'process.stdout.write("x".repeat(70*2**20)); setTimeout(()=>console.log("last line"), 7000)'`), r = await follow(dir);
	assert.equal(r.exitCode, 0); assert.match(r.out.slice(-20), /last line\n$/); assert.ok(statSync(join(dir, "log")).size < 3 * 2 ** 20);
});

test("a session that never comes back: told after an hour, once per job; finished business goes after 7 days", async () => {
	const r = root(), HOUR = 3_600_000, dirs = {}; for (const [id, c] of [["1-a", "echo secret; exit 4"], ["2-b", "exit 0"], ["3-c", "sleep 30"], ["4-d", "sleep 30"]]) dirs[id] = start(c, { root: r, id });
	await follow(dirs["1-a"]); await follow(dirs["2-b"]); markTold(dirs["2-b"]); await pidOf(dirs["3-c"]); stopJob(dirs["3-c"]); await pidOf(dirs["4-d"]);
	assert.deepEqual(leftJobs(Date.now() + 2 * HOUR, r), [], "its Pi lives and will tell it"); Object.values(dirs).forEach(orphan);
	const at = h => leftJobs(Date.now() + h * HOUR, r);
	assert.deepEqual(at(0.5).filter(x => x.fail), []);
	const [x, ...more] = at(2).filter(x => x.fail); assert.deepEqual(more, []); assert.match(x.fail, /session kairos ended with exit code 4/); assert.doesNotMatch(x.fail, /^secret/m); assert.equal(x.run, "s1/1-a");
	const wait = join(r, "s1", "5-e"); prepareJob(wait, { id: "5", command: "npm ci", cwd: tmpdir(), started: Date.now(), session: "kairos" }); orphan(wait);
	assert.match(at(2).find(x => x.run === "s1/5-e").fail, /never started/); markTold(wait);
	markTold(dirs["1-a"]); assert.deepEqual(leftJobs(Date.now() + 2 * HOUR, r, new Set(["job-left:s1/1-a"])), [{ id: "job-left:s1/1-a" }], "only an open alert is closed"); assert.deepEqual(at(2), []);
	at(24 * 8); assert.deepEqual(Object.values(dirs).map(existsSync), [false, false, false, true], "the running one stays"); stopJob(dirs["4-d"]);
});
