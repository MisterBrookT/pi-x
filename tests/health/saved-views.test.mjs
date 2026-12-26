// @area health @speed commit
// brook 2026-12-25: /health "should read from a log within 5 s". The slow views took 47 to 89 s when opened. Rule: a background worker
// saves every view with its time and keeps the last 3; showing a view only reads the last one; agents and rhythm are worked out at
// most once an hour, also after a failure, which keeps the old numbers.
import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "saved-views-")), sessions = join(dir, "sessions"); mkdirSync(sessions);
process.env.PHI_HOME = dir; process.env.PHI_SESSIONS_DIR = sessions; process.env.PHI_HISTORY_DB = join(dir, "history.db");
// A made-up `claude` first on PATH: the summary asks its version, and a test never runs the real one.
const bin = join(dir, "bin"); mkdirSync(bin); process.env.PATH = `${bin}${delimiter}${process.env.PATH}`;
writeFileSync(join(bin, "claude"), "#!/bin/sh\n[ \"$*\" = --version ] && echo '999.0.1 (Claude Code)'\n"); chmodSync(join(bin, "claude"), 0o755);
const S = await import("../../plugins/health/saved-views.ts"), { kvSet, logRead } = await import("../../plugins/shared/phidb.ts"), { viewsRun } = await import("../../plugins/health/child.ts");
const { render, parseArgs } = await import("../../plugins/health/time-report.ts"), { rowsSince } = await import("../../plugins/health/time-store.ts"), { agentsTexts } = await import("../../plugins/health/home.ts");
const lines = a => S.savedView(a)[0].lines, kept = v => logRead(`health-view/${v}`);
const call = (id, at, cwd) => [{ type: "session", id, cwd, timestamp: at(0) }, { type: "message", timestamp: at(0), message: { role: "assistant", content: [{ type: "toolCall", id: "1", name: "bash", arguments: { command: "make" } }] } }, { type: "message", timestamp: at(900), message: { role: "toolResult", toolCallId: "1", content: [] } }].map(x => JSON.stringify(x)).join("\n") + "\n";
const at = s => new Date(Date.now() - 1800_000 + s * 1000).toISOString();

test("nothing saved: every view says the first numbers are being collected; what is never kept says what is", () => {
	for (const v of ["", "dev", "mac", "phi", "agents", "agents week pi-x", "agents usage", "rhythm", "rhythm 90"]) assert.deepEqual(lines(v), ["First numbers are being collected."], v);
	assert.match(lines("agents nope")[0], /No numbers are kept for nope\. Repos: phi, pix/); assert.match(lines("rhythm 8")[0], /Days: 7, 14, 30, 90/);
	assert.equal(S.savedView("nope")[0].title, "Unknown view nope");
});

test("the last entry is shown with its time, with the day when it is not from today; 3 are kept", () => {
	const t = new Date(2026, 11, 25, 14, 50).getTime();
	for (let i = 0; i < 5; i++) S.save("dev", [{ title: "Dev", lines: [`n${i}`] }, { title: "More" }], t + i);
	assert.deepEqual(S.savedView("dev", t + 60_000).map(s => s.title), ["Dev, as of 14:50", "More"]); assert.deepEqual(lines("dev"), ["n4"]);
	assert.equal(S.savedView("dev", t + 86_400_000)[0].title, "Dev, as of 12-25 14:50");
	assert.deepEqual(kept("dev").map(e => e.data[0].lines[0]), ["n2", "n3", "n4"]);
});

test("the background worker saves every view; within the hour it leaves agents and rhythm alone; a failure keeps the old numbers", async () => {
	writeFileSync(join(sessions, "a.jsonl"), call("a", at, "/w/phi")); writeFileSync(join(sessions, "b.jsonl"), call("b", at, "/w/other"));
	const h = new DatabaseSync(process.env.PHI_HISTORY_DB); h.exec("CREATE TABLE docs(role TEXT, at TEXT, text TEXT, file TEXT)"); h.close();
	const up = setInterval(() => {}, 1000), run = async () => { await viewsRun(); return logRead("health").map(e => e.data.problem).join("\n"); };
	try {
		assert.equal(await run(), "");
		for (const v of ["", "dev", "mac", "phi", "agents", "agents day phi", "agents usage", "rhythm", "rhythm 7"]) assert.notDeepEqual(lines(v), ["First numbers are being collected."], v);
		assert.match(lines("").join("\n"), /✗ claude is 999\.0\.1, phi-anthropic says \d+\.\d+\.\d+: /);
		assert.match(lines("agents").join("\n"), /other/); assert.doesNotMatch(lines("agents phi").join("\n"), /other/);
		await run(); assert.equal(kept("agents month").length, 1); assert.equal(kept("rhythm 14").length, 1); assert.equal(kept("mac").length, 2);
		for (const v of ["agents", "rhythm"]) kvSet(`health-view-tried/${v}`, 0);
		const d = new DatabaseSync(process.env.PHI_HISTORY_DB); d.exec("DROP TABLE docs"); d.close();
		assert.match(await run(), /health views failed: rhythm: no such table: docs/);
		assert.equal(kept("agents month").length, 2, "the other one is still made"); assert.equal(kept("rhythm 14").length, 1, "the old numbers stay");
	} finally { clearInterval(up); }
});

test("this repo's work counts under both its names, and either name opens its views", () => {
	S.save("agents week pix", [{ title: "Agents", lines: ["hours"] }]); S.save("repo pix", [{ title: "pix", lines: ["runs"] }]);
	assert.deepEqual(lines("agents week pi-x"), ["hours"]); assert.deepEqual(lines("agents week pix"), ["hours"]); assert.deepEqual(lines("pi-x"), ["runs"]);
	writeFileSync(join(sessions, "old.jsonl"), call("old", at, "/w/pi-x")); const now = Date.now(), body = repo => agentsTexts([{ span: "day", repo }], now)[0].slice(1);
	assert.deepEqual(body("pix"), body("pi-x"), "work in a folder with the old name counts for pix"); assert.notDeepEqual(body("pix"), body("no-such-folder"));
});

test("one read for all agents variants gives what a read for each gave", () => {
	const now = Date.now();
	for (const a of ["", "week", "day", "phi", "week phi"]) { const o = parseArgs(a); assert.deepEqual(agentsTexts([o, parseArgs("")], now)[0], render(rowsSince(now - 40 * 86_400_000, o.repo), o, now), a); }
});
