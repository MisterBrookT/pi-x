// @area health @speed commit
// 2026-12-25: indexing the session files skipped every error, so two processes that failed on all files looked fine. Rule: a file
// that cannot be indexed does not stop the others, and the caller is told how many failed and why; the Agents view says so.
import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "index-errors-")), sessions = join(dir, "sessions"); mkdirSync(sessions);
process.env.PHI_HOME = dir; process.env.PHI_SESSIONS_DIR = sessions; process.env.PHI_HISTORY_DB = join(dir, "history.db");
const { indexAll, rowsSince } = await import("../../plugins/health/time-store.ts"), { realSources, view } = await import("../../plugins/health/home.ts");
const now = Date.now(), at = s => new Date(now - 3600_000 + s * 1000).toISOString();
for (const f of ["a", "b", "c"]) writeFileSync(join(sessions, `${f}.jsonl`), `${JSON.stringify({ type: "message", timestamp: at(0), message: { role: "assistant", content: [{ type: "toolCall", id: "1", name: "bash", arguments: { command: "ls" } }] } })}\n${JSON.stringify({ type: "message", timestamp: at(4), message: { role: "toolResult", toolCallId: "1", content: [] } })}\n`);

test("a file that cannot be read is reported; the others are indexed", { skip: process.getuid?.() === 0 && "root reads every file" }, () => {
	chmodSync(join(sessions, "b.jsonl"), 0);
	assert.throws(() => indexAll(), /^Error: 1 session file not indexed, first b\.jsonl: EACCES/);
	assert.equal(rowsSince(0).length, 2, "a and c");
	assert.match(view("agents", realSources(), now)[0].lines.at(-1), /^Incomplete: 1 session file not indexed, first b\.jsonl/);
	chmodSync(join(sessions, "b.jsonl"), 0o600);
	assert.equal(indexAll(), 1); assert.doesNotMatch(view("agents", realSources(), now)[0].lines.join("\n"), /Incomplete/);
});
