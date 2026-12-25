// @area health @speed commit
// 2026-12-25: the terminal, the hub and the background runner each bring the time index up to date, in their own process.
// Rule: two processes indexing the same session files at once save each row once.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";

const FILES = 40, ROUNDS = 6, CALLS = 5;
const store = new URL("../../plugins/health/time-store.ts", import.meta.url).href;
const line = o => `${JSON.stringify(o)}\n`, T = Date.parse("2026-12-25T00:00:00Z"), iso = s => new Date(T + s * 1000).toISOString();

/** A process that indexes once for every line it is sent, and answers with a line. */
function writer(t, sessions, dbFile) {
	const code = `const { indexFile } = await import(${JSON.stringify(store)}); console.log("ready"); process.stdin.on("data", () => { try { for (let f = 0; f < ${FILES}; f++) indexFile(${JSON.stringify(sessions)} + "/s" + f + ".jsonl"); console.log("done"); } catch (e) { console.log("error " + e.message); } });`;
	const p = spawn(process.execPath, ["--no-warnings", "--input-type=module", "-e", code], { env: { ...process.env, PHI_SESSIONS_DIR: sessions, PHI_HISTORY_DB: dbFile }, stdio: ["pipe", "pipe", "inherit"] });
	t.after(() => p.kill());
	const next = () => new Promise((ok, no) => { p.stdout.once("data", b => ok(String(b).trim())); p.once("exit", c => no(Error(`writer ended: ${c}`))); });
	return { ready: next(), index: () => { const r = next(); p.stdin.write("go\n"); return r; } };
}

for (const start of ["a new index", "an index that exists"]) test(`two processes indexing the same files at once save each row once: ${start}`, async t => {
	const dir = mkdtempSync(join(tmpdir(), "time-writers-")), sessions = join(dir, "sessions"), dbFile = join(dir, "history.db"); mkdirSync(sessions);
	if (start !== "a new index") { const x = writer(t, sessions, dbFile); await x.ready; assert.equal(await x.index(), "done"); }
	const w = [writer(t, sessions, dbFile), writer(t, sessions, dbFile)]; for (const x of w) assert.equal(await x.ready, "ready");
	for (let r = 0; r < ROUNDS; r++) {
		for (let f = 0; f < FILES; f++) for (let c = 0; c < CALLS; c++) {
			const id = `r${r}c${c}`, s = (r * CALLS + c) * 10;
			appendFileSync(join(sessions, `s${f}.jsonl`), line({ type: "message", timestamp: iso(s), message: { role: "assistant", content: [{ type: "toolCall", id, name: "bash", arguments: { command: id } }] } }) + line({ type: "message", timestamp: iso(s + 4), message: { role: "toolResult", toolCallId: id, content: [] } }));
		}
		assert.deepEqual(await Promise.all(w.map(x => x.index())), ["done", "done"], `round ${r}`);
	}
	const db = new DatabaseSync(dbFile, { readOnly: true }), n = q => db.prepare(q).get().n;
	const calls = FILES * ROUNDS * CALLS;
	assert.equal(n("SELECT count(*) n FROM (SELECT 1 FROM time_calls GROUP BY file, at, tool HAVING count(*) > 1)"), 0, "double rows");
	assert.equal(n("SELECT count(*) n FROM time_calls WHERE tool = 'bash'"), calls); assert.equal(n("SELECT count(*) n FROM time_calls WHERE tool = 'model'"), calls - FILES);
	db.close();
});
