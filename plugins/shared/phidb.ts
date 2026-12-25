// $PHI_HOME/phi.db: the small state every process (sessions, hub, daemon) shares. phi has its own code for the same file, so
// the format is the contract (tests/shared/phidb.test.mjs runs both on one file):
//   kv(key TEXT PRIMARY KEY, value TEXT json, updated INTEGER ms)
//   log(id INTEGER PRIMARY KEY, at INTEGER ms, kind TEXT, data TEXT json), index log_kind_at ON log(kind, at)
//   user_version 0 means version 1. A higher number: read, but do not write. Changes only add (a table, a column, a key).
//   Open: busy_timeout first, then WAL, then synchronous=NORMAL. Change a map: BEGIN IMMEDIATE on the one connection from
//   writable(), with this file's kvSet. Claim a key: INSERT OR IGNORE.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { homeRefusal, phiHome } from "./phi-home.ts";

/** The highest user_version this code may write: 0, which means version 1. */
const USER_VERSION = 0;
/** How long a writer waits for the lock. Writes are single small rows, so a long wait only happens under heavy load. */
const BUSY_MS = 30_000;
const DAY_MS = 86_400_000, LOG_KEEP_MS = 90 * DAY_MS;
/** Kinds kept shorter than LOG_KEEP_MS. */
const LOG_KEEP_KIND_MS: Record<string, number> = { "proc-usage": 7 * DAY_MS };

export const phiDbPath = (h = phiHome()) => join(h, "phi.db");
const dbs = new Map<string, DatabaseSync>();
const userVersion = (db: DatabaseSync) => Number(db.prepare("PRAGMA user_version").get()?.user_version);

/** WAL can report "locked" at once, without the busy wait, while another process makes the same new file. */
export function useWal(db: DatabaseSync) {
	for (let i = 0; ; i++) try { db.exec("PRAGMA journal_mode=WAL"); return; }
	catch (e) { if (i > 50) throw e; const t = Date.now() + 20; while (Date.now() < t) { /* brief wait */ } }
}

/** The one connection to phi.db per process, for reads (writes: writable()). h = the Phi home; tests pass their own. */
export function open(h = phiHome()): DatabaseSync {
	const p = phiDbPath(h), had = dbs.get(p);
	if (had) return had;
	mkdirSync(h, { recursive: true });
	const db = new DatabaseSync(p);
	try {
		// busy_timeout first: several processes opening a new db at once must wait, not fail on the WAL switch.
		db.exec(`PRAGMA busy_timeout=${BUSY_MS}`);
		if (userVersion(db) <= USER_VERSION) {
			useWal(db);
			// NORMAL: with FULL every commit fsyncs while it holds the write lock, and waiters starve on a slow disk. A crash of
			// the app loses nothing; a power cut may lose the last commits, never the file.
			db.exec("PRAGMA synchronous=NORMAL");
			db.exec(`CREATE TABLE IF NOT EXISTS kv(key TEXT PRIMARY KEY, value TEXT, updated INTEGER);
		CREATE TABLE IF NOT EXISTS log(id INTEGER PRIMARY KEY, at INTEGER, kind TEXT, data TEXT);
		CREATE INDEX IF NOT EXISTS log_kind_at ON log(kind, at);`);
		}
	} catch (e) { db.close(); throw e; }
	dbs.set(p, db);
	return db;
}
export function closePhiDb() { for (const d of dbs.values()) try { d.close(); } catch { /* already closed */ } dbs.clear(); }

/** The connection, unless a newer program raised the file's version. Asked at each write: that can happen while it is open. */
function current(h?: string): DatabaseSync {
	const db = open(h), v = userVersion(db);
	if (v > USER_VERSION) throw new Error(`phi.db (${phiDbPath(h)}) has format version ${v}; this pi-x knows version 1 and is not writing to it. Update pi-x.`);
	return db;
}
/** The connection for a write of your own (a transaction, INSERT OR IGNORE). Throws for a newer file, or the real home in a check run. */
export function writable(h = phiHome()): DatabaseSync {
	const reason = homeRefusal(undefined, h);
	if (reason) throw new Error(reason);
	return current(h);
}

export function kvGet<T = unknown>(key: string, fallback?: T, h = phiHome()): T {
	try { const r = open(h).prepare("SELECT value FROM kv WHERE key=?").get(key); return r ? JSON.parse(r.value as string) : fallback as T; } catch { return fallback as T; }
}
export function kvSet(key: string, value: unknown, h = phiHome()): void {
	writable(h).prepare("INSERT INTO kv(key,value,updated) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated=excluded.updated").run(key, JSON.stringify(value), Date.now());
}
export function kvDel(key: string, h = phiHome()): void { writable(h).prepare("DELETE FROM kv WHERE key=?").run(key); }

export function logAdd(kind: string, data: unknown, at = Date.now(), h?: string): void {
	current(h).prepare("INSERT INTO log(at,kind,data) VALUES(?,?,?)").run(at, kind, JSON.stringify(data));
}
export function logRead<T = unknown>(kind: string, since = 0, h?: string): { at: number; data: T }[] {
	try { return open(h).prepare("SELECT at, data FROM log WHERE kind=? AND at>=? ORDER BY id").all(kind, since).map(r => ({ at: r.at as number, data: JSON.parse(r.data as string) })); } catch { return []; }
}
/** Drop old rows: 90 days, or the kind's own time. */
export function prune(now = Date.now(), h?: string): void {
	const d = current(h); d.prepare("DELETE FROM log WHERE at<?").run(now - LOG_KEEP_MS);
	for (const [k, ms] of Object.entries(LOG_KEEP_KIND_MS)) d.prepare("DELETE FROM log WHERE kind=? AND at<?").run(k, now - ms);
}
/** Drop every row of a kind (tests and resets). */
export function logClear(kind: string, h?: string): void { current(h).prepare("DELETE FROM log WHERE kind=?").run(kind); }
