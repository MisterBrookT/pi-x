// @area tools @speed pr
// brook 2026-12-25 ("do all, autonomous and ambitious": pi-x works without phi): "Give the pi-x repo its own phi.db,
// phi-home and tmux-server helpers, so its plugins stop importing phi's core for them."
// Two programs, one file: phi's helper (plugins/core/phidb.ts) and ours (plugins/shared/phidb.ts) follow one written format.
import "../helpers/hermetic.mjs";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { promisify } from "node:util";
import * as ours from "../../plugins/shared/phidb.ts";
import { homeRefusal } from "../../plugins/shared/phi-home.ts";

const run = promisify(execFile), url = p => new URL(p, import.meta.url).href;
const OURS = url("../../plugins/shared/phidb.ts"), PHI = url("../../plugins/core/phidb.ts"), HOST = url("../../plugins/account/phi-host.ts");
const fresh = () => mkdtempSync(join(tmpdir(), "phidb-"));
/** Run `code` in its own process with that Phi home; -> its stdout. */
const child = async (home, code) => (await run(process.execPath, ["--input-type=module", "-e", code], { env: { ...process.env, PHI_HOME: home }, timeout: 60_000 })).stdout.trim();
const raw = (home, sql) => { const d = new DatabaseSync(join(home, "phi.db")); try { d.exec("PRAGMA busy_timeout=5000"); return d.prepare(sql).all().map(r => ({ ...r })); } finally { d.close(); } };

test("phi's helper and ours read each other's kv and log, whichever makes the file", async () => {
	const write = (from, who) => `const d = await import(${JSON.stringify(from)}); d.kvSet("${who}", { by: "${who}" }); d.logAdd("${who}", { n: 1 }, 5);`;
	const read = (from, who) => `const d = await import(${JSON.stringify(from)}); console.log(JSON.stringify([d.kvGet("${who}"), d.logRead("${who}")]));`;
	for (const order of [[PHI, OURS], [OURS, PHI]]) {
		const home = fresh();
		for (const [writer, reader, who] of [[order[0], order[1], "first"], [order[1], order[0], "second"]]) {
			await child(home, write(writer, who));
			assert.deepEqual(JSON.parse(await child(home, read(reader, who))), [{ by: who }, [{ at: 5, data: { n: 1 } }]]);
		}
	}
});

test("a new file has the same tables, index, version and settings as phi's", async () => {
	const a = fresh(), b = fresh(), schema = "SELECT type, name, tbl_name FROM sqlite_master ORDER BY name";
	await child(a, `(await import(${JSON.stringify(PHI)})).kvSet("k", 1)`);
	await child(b, `(await import(${JSON.stringify(OURS)})).kvSet("k", 1)`);
	assert.deepEqual(raw(b, schema), raw(a, schema));
	for (const t of ["kv", "log"]) assert.deepEqual(raw(b, `PRAGMA table_info(${t})`), raw(a, `PRAGMA table_info(${t})`));
	assert.deepEqual(raw(b, "PRAGMA user_version"), [{ user_version: 0 }]);
	assert.deepEqual(raw(b, "PRAGMA journal_mode"), [{ journal_mode: "wal" }]);
	const d = ours.writable(b), one = q => Object.values(d.prepare(q).get())[0];
	assert.deepEqual([one("PRAGMA busy_timeout"), one("PRAGMA synchronous")], [30_000, 1]);
	ours.closePhiDb();
});

test("processes writing at once through both helpers all land, also on a file none of them has made yet", async () => {
	const home = fresh(), N = 40;
	const log = (from, who) => child(home, `const d = await import(${JSON.stringify(from)}); for (let i = 0; i < ${N}; i++) d.logAdd("row", "${who}" + i);`);
	const count = () => child(home, `const s = (await import(${JSON.stringify(HOST)})).phiStore(); for (let i = 0; i < ${N}; i++) s.kvUpdate("count", 0, n => n + 1);`);
	await Promise.all([log(PHI, "p"), log(OURS, "o"), log(OURS, "q"), count(), count(), count()]);
	assert.equal(new Set(ours.logRead("row", 0, home).map(r => r.data)).size, 3 * N);
	assert.equal(ours.kvGet("count", 0, home), 3 * N, "no update overwrites another's");
	ours.closePhiDb();
});

test("the account store's transaction with kvSet inside does not wait on itself", async () => {
	const ms = Number(await child(fresh(), `const s = (await import(${JSON.stringify(HOST)})).phiStore(); s.kvSet("m", { a: 1 });
const t = Date.now(); s.kvUpdate("m", {}, m => ({ ...m, b: 2 })); if (s.kvGet("m").b !== 2) throw new Error("not written"); console.log(Date.now() - t);`));
	assert.ok(ms < 5000, `${ms} ms`);
});

test("a phi.db with a higher user_version is read, never written", async () => {
	const home = fresh();
	ours.kvSet("k", "old", home); ours.logAdd("l", 1, 5, home);
	// Raised while this process has the file open: the connection it already holds must stop writing too.
	raw(home, "PRAGMA user_version=2");
	const refused = () => {
		assert.equal(ours.kvGet("k", undefined, home), "old");
		assert.deepEqual(ours.logRead("l", 0, home), [{ at: 5, data: 1 }]);
		for (const [name, write] of Object.entries({
			kvSet: () => ours.kvSet("k", "new", home), kvDel: () => ours.kvDel("k", home), logAdd: () => ours.logAdd("l", 2, 6, home),
			logClear: () => ours.logClear("l", home), prune: () => ours.prune(Date.now(), home), writable: () => ours.writable(home),
		})) assert.throws(write, /phi\.db.*version 2.*not writing/, name);
	};
	refused(); ours.closePhiDb(); refused(); ours.closePhiDb();
	assert.deepEqual(raw(home, "SELECT value FROM kv"), [{ value: '"old"' }]);
	assert.equal(raw(home, "SELECT * FROM log").length, 1);
	// Opening a newer file adds none of our tables to it.
	const other = fresh(); raw(other, "PRAGMA user_version=2");
	assert.equal(ours.kvGet("k", "none", other), "none"); ours.closePhiDb();
	assert.deepEqual(raw(other, "SELECT name FROM sqlite_master"), []);
});

test("log rows are pruned after 90 days, proc-usage after 7", () => {
	const home = fresh(), now = Date.now(), day = 86_400_000;
	for (const kind of ["k", "proc-usage"]) for (const age of [1, 8, 91]) ours.logAdd(kind, age, now - age * day, home);
	ours.prune(now, home);
	assert.deepEqual(ours.logRead("k", 0, home).map(r => r.data), [1, 8]);
	assert.deepEqual(ours.logRead("proc-usage", 0, home).map(r => r.data), [1]);
	ours.closePhiDb();
});

test("a check run is refused the real ~/.phi (asked only, nothing is opened)", () => {
	const real = join(userInfo().homedir, ".phi"), was = process.env.PHI_CHECK;
	try {
		delete process.env.PHI_CHECK; assert.equal(homeRefusal(undefined, real), undefined);
		process.env.PHI_CHECK = "1"; assert.match(homeRefusal(undefined, real), /PHI_CHECK=1 refuses/); assert.equal(homeRefusal(), undefined, "a scratch home is fine");
	} finally { if (was === undefined) delete process.env.PHI_CHECK; else process.env.PHI_CHECK = was; }
});

test("without phi on disk the helpers load and work", async () => {
	const dir = fresh(), shared = join(dir, "plugins/shared"), home = join(dir, "home");
	mkdirSync(shared, { recursive: true }); writeFileSync(join(dir, "package.json"), '{"type":"module"}');
	for (const f of ["phidb.ts", "phi-home.ts", "tmux-server.ts"]) copyFileSync(new URL(`../../plugins/shared/${f}`, import.meta.url), join(shared, f));
	assert.equal(await child(home, `const d = await import(${JSON.stringify(join(shared, "phidb.ts"))}); await import(${JSON.stringify(join(shared, "tmux-server.ts"))}); d.kvSet("k", 7); console.log(d.kvGet("k"));`), "7");
});
