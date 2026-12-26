// @area job/subagents @speed pr
// @passes-on-base 2026-12-27: the same cases in 4 lanes; one after the other the night's 60 took the whole 180 s a file may take
// tools 2026-12-26: "kill -9 at a random step, result told exactly once or named as lost." A crash lost the output and the result of
// running jobs. Real Pi processes on one session file are killed at a random moment, up to three times; the last one lives.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { checkAsync, fc, SEED } from "../helpers/props.mjs";

const helper = fileURLToPath(new URL("../helpers/job-pi.mjs", import.meta.url));
async function pi(env, file, dir) {
	const p = spawn(process.execPath, ["--no-warnings", helper, file, dir], { env, stdio: ["pipe", "pipe", "inherit"] }), lines = createInterface({ input: p.stdout })[Symbol.asyncIterator]();
	const next = async () => (await lines.next()).value;
	return { p, next, say: l => { p.stdin.write(`${l}\n`); }, dead: new Promise(r => p.once("exit", r)), file: (await next()).slice(6) };
}
const results = file => readFileSync(file, "utf8").trim().split("\n").map(l => JSON.parse(l)).filter(e => e.type === "custom_message" && e.customType === "phi-background" && e.details.kept).map(e => ({ text: e.content, command: e.details.command }));

test("Pi killed at any moment: each job started is told once, with its output and exit code", { timeout: 600_000 }, async t => {
	const life = fc.record({ jobs: fc.array(fc.constantFrom(0, 0.1, 0.4, 0.9), { minLength: 1, maxLength: 2 }), killAfter: fc.integer({ min: 0, max: 900 }) });
	const LANES = 4, runs = Number(process.env.PHI_FC_RUNS ?? (process.env.PHI_FC_SEED ? 60 : 8));
	/** Its own cases: a failure prints the lane's seed, and PHI_FC_SEED=<that seed> runs them again. A round mostly waits, so the lanes share the time. */
	const lane = (_, i) => { let n = 0; return checkAsync(fc.asyncProperty(fc.array(life, { minLength: 1, maxLength: 3 }), async lives => {
		const dir = mkdtempSync(join(tmpdir(), "crash-")), env = { ...process.env, PIX_HOME: join(dir, "pix"), PHI_HOME: join(dir, "phi"), PHI_CHAT_DIR: join(dir, "chat") }, started = [];
		let file = "-";
		for (const l of lives) {
			const h = await pi(env, file, dir); file = h.file; t.after(() => h.p.kill("SIGKILL"));
			for (const s of l.jobs) { const code = 1 + n++ % 7; h.say(`echo mark-${n}-; sleep ${s}; echo end-${n}-; exit ${code}`); if (await h.next() === "started") started.push({ n, code }); }
			await new Promise(r => setTimeout(r, l.killAfter)); h.p.kill("SIGKILL"); await h.dead;
		}
		const last = await pi(env, file, dir); last.say("wait"); assert.equal(await last.next(), "quiet"); last.p.kill("SIGKILL"); await last.dead;
		const told = results(file);
		for (const { n, code } of started) {
			const mine = told.filter(x => x.command.startsWith(`echo mark-${n}-;`)); // as it was asked for, without our prefix
			assert.equal(mine.length, 1, `job ${n} told ${mine.length} times`);
			assert.match(mine[0].text, new RegExp(`mark-${n}-\\nend-${n}-[^]*exited with code ${code}`));
		}
		assert.equal(told.length, started.length);
	}), Math.ceil(runs / LANES), SEED + i); };
	await Promise.all(Array.from({ length: LANES }, lane));
});

// phi's review of #144: a heavy job had no folder while it waited, so nobody heard that it never started.
test("Pi killed while a heavy job waits for its slot: the next Pi says that it never started", { timeout: 60_000 }, async t => {
	const dir = mkdtempSync(join(tmpdir(), "crash-slot-")), agent = join(dir, "agent"), env = { ...process.env, PI_CODING_AGENT_DIR: agent, PIX_HOME: join(dir, "pix"), PHI_HOME: join(dir, "phi"), PHI_CHAT_DIR: join(dir, "chat") };
	for (const d of ["agent/slots", "phi/slots"]) { mkdirSync(join(dir, d), { recursive: true }); for (let i = 0; i < 9; i++) writeFileSync(join(dir, d, `heavy-${i}`), JSON.stringify({ pid: process.pid, session: "x", cmd: "npm ci", at: Date.now() })); }
	const a = await pi(env, "-", dir); t.after(() => a.p.kill("SIGKILL")); a.say("npm test --version"); assert.equal(await a.next(), "started"); a.p.kill("SIGKILL"); await a.dead;
	const b = await pi(env, a.file, dir); t.after(() => b.p.kill("SIGKILL")); b.say("wait"); await b.next(); b.p.kill("SIGKILL"); await b.dead;
	const told = results(a.file); assert.equal(told.length, 1); assert.match(told[0].text, /never started/); assert.equal(told[0].command, "npm test --version");
});
