// @area health @speed commit
// 2026-12-25 (agreed with phi): phi's Health page runs scripts/health.mjs. Rule: it prints the body GET /api/health answers,
// refuses more than two arguments, and a kill while it adds rows to the time index leaves an index the next run completes.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const home = mkdtempSync(join(tmpdir(), "health-command-")), script = fileURLToPath(new URL("../../scripts/health.mjs", import.meta.url));
const envFor = name => { const d = join(home, name); mkdirSync(join(d, "sessions"), { recursive: true }); return { ...process.env, PHI_HOME: d, PHI_SESSIONS_DIR: join(d, "sessions"), PHI_HISTORY_DB: join(d, "history.db") }; };
const args = a => ["--no-warnings", script, ...a];
const run = (env, ...a) => { const r = spawnSync(process.execPath, args(a), { encoding: "utf8", env }); return { code: r.status, body: JSON.parse(r.stdout), err: r.stderr }; };

test("each view answers the body of today's route", async () => {
	const env = envFor("same"); for (const k of ["PHI_HOME", "PHI_SESSIONS_DIR", "PHI_HISTORY_DB"]) process.env[k] = env[k];
	const { hub } = await import("../../plugins/health/hub.ts"), route = hub({});
	for (const a of [[], ["dev"], ["agents"], ["agents", "week phi"], ["agents", "usage"], ["rhythm", "7"], ["nope"]]) {
		const r = run(env, ...a), want = (await route.route("GET", ["/api/health", ...a].join("/"))).body;
		const still = b => JSON.parse(JSON.stringify(b).replace(/mac: [^"]*/g, "mac")); // load and memory change between two reads
		assert.equal(r.code, 0, r.err); assert.deepEqual(still(r.body), still(want), a.join(" "));
	}
	const mac = run(env, "mac"); assert.equal(mac.code, 0); assert.ok(mac.body.sections.length);
	// Its values come from macOS; elsewhere (CI is Linux) they cannot be read, which is a red section, not a crash.
	assert.equal(mac.body.sections.some(s => s.title === "Error" && s.red), process.platform !== "darwin", JSON.stringify(mac.body.sections).slice(0, 300));
});

test("more than two arguments are refused with only an error", () => {
	const r = run(envFor("refused"), "agents", "week", "phi"); assert.equal(r.code, 2); assert.deepEqual(Object.keys(r.body), ["error"]);
});

test("killed while it adds rows: the index stays readable and the next run completes it, no row twice", async () => {
	const env = envFor("killed"), FILES = 30, CALLS = 1500, T = Date.now() - 6 * 3600_000;
	for (let f = 0; f < FILES; f++) {
		let s = ""; const at = i => new Date(T + i * 4000).toISOString();
		for (let c = 0; c < CALLS; c++) s += `${JSON.stringify({ type: "message", timestamp: at(2 * c), message: { role: "assistant", content: [{ type: "toolCall", id: `c${c}`, name: "bash", arguments: { command: "ls" } }] } })}\n${JSON.stringify({ type: "message", timestamp: at(2 * c + 1), message: { role: "toolResult", toolCallId: `c${c}`, content: [] } })}\n`;
		writeFileSync(join(env.PHI_SESSIONS_DIR, `s${f}.jsonl`), s);
	}
	const files = () => { try { const d = new DatabaseSync(env.PHI_HISTORY_DB, { readOnly: true }); try { return d.prepare("SELECT count(*) n FROM time_files").get().n; } finally { d.close(); } } catch { return 0; } };
	const p = spawn(process.execPath, args(["agents"]), { env, stdio: "ignore" }), ended = new Promise(ok => p.once("exit", (code, signal) => ok(signal)));
	while (!files() && p.exitCode === null) await new Promise(ok => setTimeout(ok, 2));
	p.kill("SIGKILL"); assert.equal(await ended, "SIGKILL");
	const part = files(); assert.ok(part > 0 && part < FILES, `killed after ${part} of ${FILES} files`);
	const other = spawn(process.execPath, args(["agents"]), { env, stdio: "ignore" }), done = new Promise(ok => other.once("exit", ok));
	assert.equal(run(env, "agents").code, 0); assert.equal(await done, 0, "another process writing at the same time");
	const d = new DatabaseSync(env.PHI_HISTORY_DB, { readOnly: true }), n = q => d.prepare(q).get().n;
	assert.equal(n("SELECT count(*) n FROM time_files"), FILES); assert.equal(n("SELECT count(*) n FROM time_calls WHERE tool='bash'"), FILES * CALLS); assert.equal(n("SELECT count(*) n FROM time_calls WHERE tool='model'"), FILES * (CALLS - 1));
	d.close();
});
