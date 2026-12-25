// @area history @speed commit
// 2026-12-25: 9 messages were in the real search index twice. Two processes read the same saved position of a session file before
// either held the write lock, then both added the same messages. Rule: two processes indexing the same files at once add each once.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";

const FILES = 40, ROUNDS = 6, EACH = 5, store = new URL("../../plugins/history/store.ts", import.meta.url).href;

/** A process that indexes every file once for each line it is sent, and answers with a line. */
function writer(t, sessions, dbFile) {
	const code = `const { indexFile } = await import(${JSON.stringify(store)}); console.log("ready"); process.stdin.on("data", () => { try { for (let f = 0; f < ${FILES}; f++) indexFile(${JSON.stringify(sessions)} + "/s" + f + ".jsonl"); console.log("done"); } catch (e) { console.log("error " + e.message); } });`;
	const p = spawn(process.execPath, ["--no-warnings", "--input-type=module", "-e", code], { env: { ...process.env, PHI_SESSIONS_DIR: sessions, PHI_HISTORY_DB: dbFile }, stdio: ["pipe", "pipe", "inherit"] });
	t.after(() => p.kill());
	const next = () => new Promise((ok, no) => { p.stdout.once("data", b => ok(String(b).trim())); p.once("exit", c => no(Error(`writer ended: ${c}`))); });
	return { ready: next(), index: () => { const r = next(); p.stdin.write("go\n"); return r; } };
}

for (const start of ["a new index", "an index that exists"]) test(`two processes indexing the same session files at once add each message once: ${start}`, async t => {
	const dir = mkdtempSync(join(tmpdir(), "history-writers-")), sessions = join(dir, "sessions"), dbFile = join(dir, "history.db"); mkdirSync(sessions);
	for (let f = 0; f < FILES; f++) appendFileSync(join(sessions, `s${f}.jsonl`), `${JSON.stringify({ type: "session", id: `s${f}` })}\n`);
	if (start !== "a new index") { const x = writer(t, sessions, dbFile); await x.ready; assert.equal(await x.index(), "done"); }
	const w = [writer(t, sessions, dbFile), writer(t, sessions, dbFile)]; for (const x of w) assert.equal(await x.ready, "ready");
	for (let r = 0; r < ROUNDS; r++) {
		for (let f = 0; f < FILES; f++) for (let c = 0; c < EACH; c++) appendFileSync(join(sessions, `s${f}.jsonl`), `${JSON.stringify({ type: "message", id: `r${r}c${c}`, timestamp: "2026-12-25T00:00:00Z", message: { role: "user", content: [{ type: "text", text: `kumquat ${r} ${c}` }] } })}\n`);
		assert.deepEqual(await Promise.all(w.map(x => x.index())), ["done", "done"], `round ${r}`);
	}
	const db = new DatabaseSync(dbFile, { readOnly: true }), n = q => db.prepare(q).get().n;
	assert.equal(n("SELECT count(*) n FROM (SELECT 1 FROM docs GROUP BY file, entry HAVING count(*) > 1)"), 0, "messages saved twice");
	assert.equal(n("SELECT count(*) n FROM docs"), FILES * ROUNDS * EACH); assert.equal(n(`SELECT count(*) n FROM fts WHERE fts MATCH '"kumquat"'`), FILES * ROUNDS * EACH);
	db.close();
});
