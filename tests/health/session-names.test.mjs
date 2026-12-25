// @area health @speed commit
// 2026-12-25: /health agents spent about half its time (27 to 31 s, cold) looking for files without a name through every call row.
// Rule: that check reads only the small file table; a recent file from an old index still gets its name, and so does a new session.
import test from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "session-names-")), sessions = join(dir, "sessions"); mkdirSync(sessions);
process.env.PHI_HOME = dir; process.env.PHI_SESSIONS_DIR = sessions; process.env.PHI_HISTORY_DB = join(dir, "history.db");
const { indexAll, rowsSince } = await import("../../plugins/health/time-store.ts");
const NOW = Date.now(), DAY = 86400_000, line = o => `${JSON.stringify(o)}\n`, file = n => join(sessions, `${n}.jsonl`);
const named = (n, name) => appendFileSync(file(n), line({ type: "session_info", name }));
const call = (n, at) => appendFileSync(file(n), line({ type: "message", timestamp: new Date(at).toISOString(), message: { role: "assistant", content: [{ type: "toolCall", id: `${at}`, name: "bash", arguments: { command: "ls" } }] } }) + line({ type: "message", timestamp: new Date(at + 4000).toISOString(), message: { role: "toolResult", toolCallId: `${at}`, content: [] } }));
const names = from => Object.fromEntries(rowsSince(from).map(r => [r.file.split("/").pop(), r.name]));
const saved = () => { const d = new DatabaseSync(process.env.PHI_HISTORY_DB); try { return Object.fromEntries(d.prepare("SELECT path, name FROM time_files").all().map(r => [r.path.split("/").pop(), r.name])); } finally { d.close(); } };

test("a recent file from an old index gets its name once; an old one waits until it is asked for", () => {
	named("recent", "kestrel"); call("recent", NOW - DAY); named("old", "heron"); call("old", NOW - 60 * DAY); indexAll();
	const d = new DatabaseSync(process.env.PHI_HISTORY_DB); d.exec("UPDATE time_files SET name=NULL"); d.close(); // as an index from before names were kept
	assert.deepEqual(names(NOW - 28 * DAY), { "recent.jsonl": "kestrel" }); assert.deepEqual(saved(), { "recent.jsonl": "kestrel", "old.jsonl": null });
	assert.deepEqual(names(NOW - 90 * DAY), { "recent.jsonl": "kestrel", "old.jsonl": "heron" });
});

test("a new session has no name until it is given one; then the next read shows it", () => {
	call("new", NOW - 3600_000); indexAll(); assert.equal(names(NOW - DAY / 2)["new.jsonl"], "");
	named("new", "osprey"); indexAll(); assert.equal(names(NOW - DAY / 2)["new.jsonl"], "osprey");
});
