// @area job/subagents @speed pr
// tools 2026-12-26: an update or `session restart` stopped running jobs. Now they go on, and the next Pi of the session has them in
// full: result, memory and process limits, time limit, heavy slot. A quit by hand still stops them. Real Pi processes.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const helper = fileURLToPath(new URL("../helpers/job-pi.mjs", import.meta.url)), sleep = ms => new Promise(r => setTimeout(r, ms));
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
async function until(what, ok, ms = 15_000) { for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) { const v = ok(); if (v) return v; } assert.fail(`not in ${ms} ms: ${what}`); }

function world(t, jobs = {}) {
	const dir = mkdtempSync(join(tmpdir(), "restart-")), env = { ...process.env, PIX_HOME: join(dir, "pix"), PHI_HOME: join(dir, "phi"), PHI_CHAT_DIR: join(dir, "chat"), PI_CODING_AGENT_DIR: join(dir, "agent") };
	for (const d of ["phi", "agent"]) mkdirSync(join(dir, d)); writeFileSync(join(dir, "phi/config.json"), JSON.stringify({ knobs: { jobs: { everySeconds: 1, ...jobs } } }));
	const w = { dir, file: "-" };
	w.open = async () => {
		const p = spawn(process.execPath, ["--no-warnings", helper, w.file, dir], { env, stdio: ["pipe", "pipe", "inherit"] }), lines = createInterface({ input: p.stdout })[Symbol.asyncIterator]();
		t.after(() => p.kill("SIGKILL"));
		const next = async () => (await lines.next()).value, dead = new Promise(r => p.once("exit", r));
		w.file = (await next()).slice(6);
		const h = { p, ask: async l => { p.stdin.write(`${typeof l === "string" ? l : JSON.stringify(l)}\n`); return next(); } };
		/** End this Pi in the given way; the Pi that comes back. */
		h.back = async how => { p.stdin.write(`${how}\n`); if (how === "update") { assert.match(await next(), /^ready /); return h; } await dead; return w.open(); };
		h.end = async how => { p.stdin.write(`${how}\n`); await dead; };
		return h;
	};
	const folders = () => { const root = join(dir, "pix/jobs"); return existsSync(root) ? readdirSync(root).flatMap(s => readdirSync(join(root, s)).filter(n => n !== "restart").map(n => join(root, s, n))) : []; };
	w.shell = () => until("the job's shell", () => { const f = folders().map(d => join(d, "pid")).find(existsSync); return f && Number(readFileSync(f, "utf8").split(" ")[0]); });
	w.told = () => readFileSync(w.file, "utf8").trim().split("\n").map(l => JSON.parse(l)).filter(e => e.type === "custom_message" && e.customType === "phi-background" && e.details.kept).map(e => e.content);
	w.slots = () => ["phi", "agent"].map(d => join(dir, d, "slots")).filter(existsSync).flatMap(d => readdirSync(d).map(n => JSON.parse(readFileSync(join(d, n), "utf8"))));
	return w;
}
const ways = ["restart", ...typeof process.execve === "function" ? ["update"] : []];

for (const how of ways) {
	test(`${how}: a job goes on in the same process, and is told once with all its output`, { timeout: 60_000 }, async t => {
		const w = world(t), a = await w.open(); await a.ask("echo one-; sleep 4; echo two-; exit 3"); const pid = await w.shell();
		const b = await a.back(how); assert.ok(alive(pid), "the same shell still runs"); assert.equal(await b.ask("wait"), "quiet");
		assert.equal(w.told().length, 1); assert.match(w.told()[0], /one-\ntwo-[^]*exited with code 3/);
	});

	test(`${how}: the process limit still ends the job`, { timeout: 60_000 }, async t => {
		const w = world(t, { maxProcs: 6 }), a = await w.open(), go = join(w.dir, "go");
		await a.ask(`while [ ! -e '${go}' ]; do sleep 0.2; done; for i in 1 2 3 4 5 6 7 8 9; do sleep 60 & done; wait`); const pid = await w.shell();
		const b = await a.back(how); assert.ok(alive(pid)); writeFileSync(go, ""); assert.equal(await b.ask("wait"), "quiet");
		assert.equal(w.told().length, 1); assert.match(w.told()[0], /killed: \d+ processes over the 6 cap/); assert.ok(!alive(pid));
	});

	test(`${how}: the time limit counts from the job's start`, { timeout: 60_000 }, async t => {
		const w = world(t), a = await w.open(), t0 = Date.now(); await a.ask({ command: "echo begun; sleep 60", timeout: 8 }); const pid = await w.shell();
		const b = await a.back(how); assert.equal(await b.ask("wait"), "quiet"); const took = Date.now() - t0;
		assert.ok(took >= 7_500 && took < 14_000, `ended after ${took} ms`); assert.ok(!alive(pid));
		assert.equal(w.told().length, 1); assert.match(w.told()[0], /timed out after 8 seconds/);
	});

	// `at`: end Pi at once, when the slot may still be in its own name, or later, when the job's shell has it.
	for (const at of ["at once", "later"]) test(`${how} ${at}: a heavy job keeps its slot until it ends, then the slot is free`, { timeout: 60_000 }, async t => {
		const w = world(t, { heavySlots: 1 }), a = await w.open(), pi = a.p.pid;
		await a.ask("sleep 5; npm test --version"); if (at === "later") { const pid = await w.shell(); await until("the slot is the shell's", () => w.slots()[0]?.pid === pid); }
		const b = await a.back(how); assert.ok(w.slots().every(s => s.pid !== pi), "no slot in the name of the Pi that ended");
		if (at === "later") assert.ok(alive(w.slots()[0].pid));
		await b.ask("npm --version; echo npm test"); assert.equal(await b.ask("wait"), "quiet");
		assert.equal(w.told().length, 2); assert.equal(w.slots().filter(s => alive(s.pid)).length, 0);
	});
}

test("quit by hand: the job is stopped, and nothing is told later", { timeout: 60_000 }, async t => {
	const w = world(t), a = await w.open(); await a.ask("sleep 60"); const pid = await w.shell();
	await a.end("quit"); await until("the job's shell is gone", () => !alive(pid));
	const b = await w.open(); assert.equal(await b.ask("wait"), "quiet"); assert.deepEqual(w.told(), []);
});
