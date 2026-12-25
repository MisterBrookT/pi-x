// @area account @speed commit
// tools 2026-12-25: phi will write the session events (~/.phi/state/events/session), so pi-x's readers must work when that log is
// missing or empty. Usage: every turn still counts from the plugin's own file, once.
import "./phi-host.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "usage-no-log-")), events = process.env.STATE_EVENTS = join(dir, "events");
const { read } = await import("../../plugins/account/usage.ts");
const turn = { at: "2026-12-25T10:00:00.000Z", session: "s1", turn: 1, trigger: "user", provider: "p", model: "m", account: "a", input: 10, output: 5, cacheRead: 0, cacheWrite: 0, total: 15 };
const file = join(dir, "usage.jsonl");
writeFileSync(file, JSON.stringify(turn) + "\n");
const totals = () => read(file).map(t => t.total);

test("no log folder, an empty folder, an empty file and a torn line: the turn counts once", () => {
	assert.deepEqual(totals(), [15], "no folder");
	mkdirSync(join(events, "session"), { recursive: true });
	assert.deepEqual(totals(), [15], "empty folder");
	writeFileSync(join(events, "session/s1.jsonl"), "");
	assert.deepEqual(totals(), [15], "empty file");
	writeFileSync(join(events, "session/s1.jsonl"), '{"v":1,"ts":17');
	assert.deepEqual(totals(), [15], "torn line");
});
