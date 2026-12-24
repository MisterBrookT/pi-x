// @area health @speed pr
// tools 2026-12-24: "Run it in a child process with one total limit (60 s). The session never blocks; if time runs out, the
// alert goes out without folder sizes. Measure only when the alert starts and then at most every 6 hours, not each tick."
// `du` over 93 folders inside a session froze it for about 3 min at every health tick while the disk alert was on.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

const HOME = process.env.HOME = mkdtempSync(join(tmpdir(), "health-child-")), BIN = join(HOME, "bin"), CALLS = join(HOME, "calls");
process.env.PHI_HOME = join(HOME, ".phi"); process.env.PHI_SESSIONS_DIR = join(HOME, "sessions"); process.env.PHI_HISTORY_DB = join(HOME, ".phi/history.db");
for (const d of [".phi/releases", ".phi/logs", "workspace/tools/phi-x", "workspace/tools/other", "bin", "sessions"]) mkdirSync(join(HOME, d), { recursive: true });
process.env.PATH = `${BIN}${delimiter}${process.env.PATH}`;
test.after(() => rmSync(HOME, { recursive: true, force: true, maxRetries: 5 }));
/** A du that takes `secs`, notes its niceness, and gives releases 3 GB, phi-x 2 GB and everything else 1 GB. */
function fakeDu(secs, exit = 0) {
	rmSync(CALLS, { force: true });
	writeFileSync(join(BIN, "du"), `#!/bin/sh\necho "nice $(ps -o nice= -p $$ | tr -d ' ')" >> "${CALLS}"\nsleep ${secs}\nshift\nfor p in "$@"; do case "$p" in */releases) k=3145728;; */phi-x) k=2097152;; *) k=1048576;; esac; printf '%s\\t%s\\n' $k "$p"; done\nexit ${exit}\n`);
	chmodSync(join(BIN, "du"), 0o755);
}
const calls = () => existsSync(CALLS) ? readFileSync(CALLS, "utf8").trim().split("\n") : [];
const R = await import("../../plugins/health/resources.ts"), C = await import("../../plugins/health/child.ts");
const { kvGet, kvSet, logRead } = await import("../../plugins/shared/phidb.ts");
const GB = 1024 ** 3;
let alerting = false;
/** One tick's disk check; the test must stay up for the child, which does not hold a session open. */
async function tick(o) {
	const up = setInterval(() => {}, 1000);
	try { return await R.checkDisk({ freeBytes: () => 9 * GB, hints: started => C.diskHints(started, o), alerting: () => alerting, save: a => { alerting = a; } }); } finally { clearInterval(up); }
}
const fresh = () => { alerting = false; kvSet("health-disk-dirs", null); };

test("a slow du never stops the session's event loop, and a second tick does not measure again", async () => {
	fresh(); fakeDu(2);
	let last = Date.now(), worst = 0;
	const timer = setInterval(() => { worst = Math.max(worst, Date.now() - last); last = Date.now(); }, 20);
	let first; try { first = await tick(); await new Promise(r => setTimeout(r, 60)); } finally { clearInterval(timer); }
	assert.ok(worst < 1000, `the loop stood still for ${worst} ms`);
	assert.match(first.fail, /9\.0 GB free.*~\/\.phi\/releases 3\.0 GB/);
	assert.match(first.fail, /~\/workspace\/tools\/phi-x 2\.0 GB/);
	assert.doesNotMatch(first.fail, /tools\/other/);
	assert.equal((await tick()).fail, first.fail, "the same sizes, from the first measure");
	assert.equal(calls().length, 1);
	assert.notEqual(calls()[0], "nice 0", "it runs at low priority");
	await tick({ now: Date.now() + 6 * 3_600_000 });
	assert.equal(calls().length, 2, "measured again after 6 h");
});

test("out of time: the alert goes out without sizes, it is logged, and the next tick does not try again", async () => {
	fresh(); fakeDu(30);
	const start = Date.now(), r = await tick({ limitMs: 1000 });
	assert.ok(Date.now() - start < 10_000);
	assert.match(r.fail, /9\.0 GB free.*none found/);
	assert.match(logRead("health").map(x => x.data.problem).join("\n"), /disk sizes failed: stopped at the time limit/);
	await tick({ limitMs: 1000 });
	assert.equal(calls().length, 1);
});

test("one measure at a time across sessions; a folder du cannot read does not lose the rest", async () => {
	fresh(); fakeDu(1, 1);
	const all = await Promise.all([1, 2, 3].map(() => { alerting = false; return tick(); }));
	assert.equal(calls().length, 1);
	assert.ok(all.some(r => /releases 3\.0 GB/.test(r.fail)));
});

test("the session index is brought up to date in its own process", async () => {
	writeFileSync(join(HOME, "sessions/a.jsonl"), JSON.stringify({ type: "session", id: "s1", cwd: "/x" }) + "\n");
	const up = setInterval(() => {}, 1000);
	try { await C.indexRun(); } finally { clearInterval(up); }
	const { DatabaseSync } = await import("node:sqlite"), db = new DatabaseSync(process.env.PHI_HISTORY_DB, { readOnly: true });
	assert.equal(db.prepare("SELECT session FROM time_files").get().session, "s1");
	db.close();
});

// tools 2026-12-24: "make sure a session reload or exit can't leave" half-done work behind.
test("the work finishes after its session exits", async () => {
	fresh(); fakeDu(2);
	const url = new URL("../../plugins/health/child.ts", import.meta.url).href;
	// The session leaves as soon as du has started.
	const session = spawn(process.execPath, ["--input-type=module", "-e", `const { existsSync } = await import("node:fs"), { diskHints } = await import(${JSON.stringify(url)}); void diskHints(true); setInterval(() => { if (existsSync(${JSON.stringify(CALLS)})) process.exit(0); }, 20);`], { stdio: "ignore" });
	assert.equal(await new Promise(r => session.once("exit", r)), 0);
	const dirs = () => kvGet("health-disk-dirs", null)?.dirs ?? [];
	assert.deepEqual(dirs(), [], "still measuring when the session is gone");
	const end = Date.now() + 20_000;
	while (!dirs().length) { assert.ok(Date.now() < end, "the measure never finished"); await new Promise(r => setTimeout(r, 25)); }
	assert.match(dirs()[0], /releases 3\.0 GB/);
});

test("a process that cannot start is logged, not thrown", async () => {
	await C.runChild({ what: "disk sizes", file: join(HOME, "no-such-dir/x.mjs"), args: [], killMs: 1000 });
	assert.match(logRead("health").map(x => x.data.problem).join("\n"), /disk sizes process did not run: .*ENOENT/);
});
