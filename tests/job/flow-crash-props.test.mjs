// @area job/subagents @speed pr
// tools 2026-12-26: "kill -9 at a random step, result told exactly once or named as lost." A crash lost the output and the result of
// running jobs. Real Pi processes on one session file are killed at a random moment, up to three times; the last one lives.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { checkAsync, fc } from "../helpers/props.mjs";

const helper = fileURLToPath(new URL("../helpers/job-pi.mjs", import.meta.url));
async function pi(env, file, dir) {
	const p = spawn(process.execPath, ["--no-warnings", helper, file, dir], { env, stdio: ["pipe", "pipe", "inherit"] }), lines = createInterface({ input: p.stdout })[Symbol.asyncIterator]();
	const next = async () => (await lines.next()).value;
	return { p, next, say: l => { p.stdin.write(`${l}\n`); }, dead: new Promise(r => p.once("exit", r)), file: (await next()).slice(6) };
}
const results = file => readFileSync(file, "utf8").trim().split("\n").map(l => JSON.parse(l)).filter(e => e.type === "custom_message" && e.customType === "phi-background" && e.details.kept).map(e => e.content);

test("Pi killed at any moment: each job started is told once, with its output and exit code", { timeout: 600_000 }, async t => {
	const life = fc.record({ jobs: fc.array(fc.constantFrom(0, 0.1, 0.4, 0.9), { minLength: 1, maxLength: 2 }), killAfter: fc.integer({ min: 0, max: 900 }) });
	let n = 0;
	await checkAsync(fc.asyncProperty(fc.array(life, { minLength: 1, maxLength: 3 }), async lives => {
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
			const mine = told.filter(x => x.includes(`end-${n}-\n`) || x.includes(`echo mark-${n}-;`));
			assert.equal(mine.length, 1, `job ${n} told ${mine.length} times`);
			assert.match(mine[0], new RegExp(`mark-${n}-\\nend-${n}-[^]*exited with code ${code}`));
		}
		assert.equal(told.length, started.length);
	}), Number(process.env.PHI_FC_RUNS ?? (process.env.PHI_FC_SEED ? 60 : 8)));
});
