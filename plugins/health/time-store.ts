/**
 * /health agents index (was /pulse): one row per tool call (and per model gap) of ~/.pi/agent/sessions, in ~/.phi/history.db.
 * Duration = toolResult time - toolCall time (paired by id); model = toolResult -> next assistant message, under 600 s.
 * Incremental per file by byte offset, like history/store.ts; calls still waiting for their result are kept in
 * time_pending so a result in a later read still pairs.
 */
import { closeSync, mkdirSync, openSync, readdirSync, readSync, statSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { category, RULES, type Row } from "./time-classify.ts";
import { useWal } from "../shared/phidb.ts";

const MODEL_MAX_S = 600, CALL_MAX_S = 3600;
const sessionsDir = () => process.env.PHI_SESSIONS_DIR ?? join(homedir(), ".pi", "agent", "sessions");
const dbPath = () => process.env.PHI_HISTORY_DB ?? join(process.env.PHI_HOME ?? join(homedir(), ".phi"), "history.db");

let db: DatabaseSync | undefined, opened = "";
function open(): DatabaseSync {
	const p = dbPath();
	if (db && opened === p) return db;
	db?.close(); db = undefined;
	mkdirSync(dirname(p), { recursive: true });
	const d = new DatabaseSync(p);
	try { setup(d); } catch (e) { d.close(); throw e; } // never keep one that is only half set up
	db = d; opened = p;
	return d;
}

/** The terminal, the hub and the background runner write here at the same time: read what decides a write under the write lock. */
function locked<T>(d: DatabaseSync, work: () => T): T {
	d.exec("BEGIN IMMEDIATE");
	try { const r = work(); d.exec("COMMIT"); return r; } catch (e) { d.exec("ROLLBACK"); throw e; }
}

function setup(d: DatabaseSync) {
	d.exec("PRAGMA busy_timeout=5000");
	useWal(d);
	locked(d, () => tables(d));
}
function tables(db: DatabaseSync) {
	db.exec(`CREATE TABLE IF NOT EXISTS time_files(path TEXT PRIMARY KEY, offset INTEGER, ino INTEGER, session TEXT, cwd TEXT, last_role TEXT, last_at INTEGER);
		CREATE TABLE IF NOT EXISTS time_calls(file TEXT, session TEXT, cwd TEXT, at INTEGER, tool TEXT, cat TEXT, kind TEXT, cmd TEXT, sec REAL, out TEXT);
		CREATE INDEX IF NOT EXISTS time_calls_at ON time_calls(at);
		CREATE INDEX IF NOT EXISTS time_calls_file ON time_calls(file);
		CREATE TABLE IF NOT EXISTS time_pending(file TEXT, id TEXT, at INTEGER, tool TEXT, cmd TEXT, PRIMARY KEY(file, id));
		CREATE TABLE IF NOT EXISTS time_meta(k TEXT PRIMARY KEY, v TEXT);`);
	// brook 12-14 (/pulse per-session lines): the session's name (pi's session_info); NULL = not read yet (older index).
	if (!(db.prepare("PRAGMA table_info(time_files)").all() as { name: string }[]).some((c) => c.name === "name")) db.exec("ALTER TABLE time_files ADD COLUMN name TEXT");
	const v = (db.prepare("SELECT v FROM time_meta WHERE k='rules'").get() as any)?.v;
	if (v !== String(RULES)) db.exec(`DELETE FROM time_calls; DELETE FROM time_pending; DELETE FROM time_files; INSERT OR REPLACE INTO time_meta VALUES ('rules', '${RULES}');`);
}

const textOf = (c: unknown) => Array.isArray(c) ? c.filter((p: any) => p?.type === "text").map((p: any) => String(p.text)).join("\n") : String(c ?? "");
/** Output fingerprint for overshoot: last 200 chars, digits and spaces dropped (timers and counters change). */
const fingerprint = (s: string) => s.slice(-400).replace(/[\d\s]+/g, "").slice(-200);

type Pos = { session: string; cwd: string; name: string; lastRole: string; lastAt: number; added: number };
type Stmts = { ins: any; pend: any; take: any };

/** One parsed jsonl entry: track session/cwd, add a model gap or a paired call. */
function entry(path: string, e: any, p: Pos, s: Stmts) {
	if (e.type === "session") { if (e.id) p.session = String(e.id); if (e.cwd) p.cwd = String(e.cwd); return; }
	if (e.type === "session_info") { if (typeof e.name === "string") p.name = e.name; return; }
	const m = e.message, role = m?.role, t = Date.parse(e.timestamp);
	if (!role || !Number.isFinite(t)) return;
	if (role === "assistant") assistant(path, m, t, p, s);
	else if (role === "toolResult" && m.toolCallId) paired(path, s.take.get(path, String(m.toolCallId)), t, m, p, s);
	p.lastRole = role; p.lastAt = t;
}
function assistant(path: string, m: any, t: number, p: Pos, s: Stmts) {
	const gap = t - p.lastAt;
	if (p.lastRole === "toolResult" && gap >= 0 && gap < MODEL_MAX_S * 1000) { s.ins.run(path, p.session, p.cwd, p.lastAt, "model", "model", "", "", gap / 1000, ""); p.added++; }
	for (const x of Array.isArray(m.content) ? m.content : []) if (x?.type === "toolCall" && x.id) s.pend.run(path, String(x.id), t, String(x.name ?? ""), String(x.arguments?.command ?? "").slice(0, 300));
}
function paired(path: string, c: any, t: number, m: any, p: Pos, s: Stmts) {
	if (!c) return;
	const sec = (t - c.at) / 1000;
	if (sec < 0 || sec >= CALL_MAX_S) return;
	const { cat, kind } = category(c.tool, c.cmd);
	s.ins.run(path, p.session, p.cwd, c.at, c.tool, cat, kind, c.tool === "bash" ? c.cmd : "", sec, kind ? fingerprint(textOf(m.content)) : ""); p.added++;
}

type Saved = { offset: number; ino: number; session: string; cwd: string; name: string | null; last_role: string; last_at: number };
type OnDisk = { size: number; ino: number };

/** Index new complete lines of one session file. Returns rows added. @public used by tests */
export function indexFile(path: string): number {
	const d = open();
	const saved = () => d.prepare("SELECT offset, ino, session, cwd, name, last_role, last_at FROM time_files WHERE path=?").get(path) as Saved | undefined;
	const now = (): OnDisk | undefined => { try { return statSync(path); } catch { return undefined; } };
	const same = (row?: Saved, st?: OnDisk) => !st || (st.size === row?.offset && row.ino === st.ino);
	if (same(saved(), now())) return 0; // most files: no lock needed
	return locked(d, () => { const row = saved(), st = now(); return same(row, st) ? 0 : addNew(d, path, row, st!); });
}
function addNew(d: DatabaseSync, path: string, row: Saved | undefined, st: OnDisk): number {
	const reset = !row || row.ino !== st.ino || st.size < row.offset;
	if (reset) for (const t of ["time_calls", "time_pending"]) d.prepare(`DELETE FROM ${t} WHERE file=?`).run(path);
	const p: Pos = reset ? { session: basename(path, ".jsonl"), cwd: "", name: "", lastRole: "", lastAt: 0, added: 0 } : { session: row.session, cwd: row.cwd, name: row.name ?? nameOf(path), lastRole: row.last_role, lastAt: row.last_at, added: 0 };
	const s: Stmts = {
		ins: d.prepare("INSERT INTO time_calls(file, session, cwd, at, tool, cat, kind, cmd, sec, out) VALUES (?,?,?,?,?,?,?,?,?,?)"),
		pend: d.prepare("INSERT OR REPLACE INTO time_pending(file, id, at, tool, cmd) VALUES (?,?,?,?,?)"),
		take: d.prepare("DELETE FROM time_pending WHERE file=? AND id=? RETURNING at, tool, cmd"),
	};
	const offset = readLines(path, reset ? 0 : row.offset, (line) => {
		if (!/"type":"(?:message|session|session_info)"/.test(line.subarray(0, 300).toString())) return;
		let e: any; try { e = JSON.parse(line.toString()); } catch { return; }
		entry(path, e, p, s);
	});
	d.prepare("INSERT INTO time_files(path, offset, ino, session, cwd, name, last_role, last_at) VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(path) DO UPDATE SET offset=excluded.offset, ino=excluded.ino, session=excluded.session, cwd=excluded.cwd, name=excluded.name, last_role=excluded.last_role, last_at=excluded.last_at")
		.run(path, offset, st.ino, p.session, p.cwd, p.name, p.lastRole, p.lastAt);
	return p.added;
}

/** The last session_info name in a file (for files indexed before names were kept). */
function nameOf(path: string): string {
	let name = "";
	try { readLines(path, 0, (line) => { if (line.includes('"type":"session_info"')) { try { const e = JSON.parse(line.toString()); if (typeof e.name === "string") name = e.name; } catch {} } }); } catch {}
	return name;
}

/** Call `each` for every complete line from `offset`; returns the offset after the last complete line. */
function readLines(path: string, offset: number, each: (line: Buffer) => void): number {
	const fd = openSync(path, "r"), buf = Buffer.alloc(8 << 20);
	let carry: Buffer = Buffer.alloc(0), pos = offset;
	try {
		for (let n = readSync(fd, buf, 0, buf.length, pos); n > 0; n = readSync(fd, buf, 0, buf.length, pos)) {
			pos += n;
			const chunk = carry.length ? Buffer.concat([carry, buf.subarray(0, n)]) : buf.subarray(0, n);
			let start = 0;
			for (let nl = chunk.indexOf(10); nl !== -1; nl = chunk.indexOf(10, start)) { each(chunk.subarray(start, nl)); offset += nl - start + 1; start = nl + 1; }
			carry = Buffer.from(chunk.subarray(start));
		}
	} finally { closeSync(fd); }
	return offset;
}

/** Index every session file changed since `sinceMs` (mtime). */
export function indexAll(root = sessionsDir(), sinceMs = 0): number {
	let n = 0;
	const walk = (dir: string) => { let es; try { es = readdirSync(dir, { withFileTypes: true }); } catch { return; } for (const e of es) { const p = join(dir, e.name); if (e.isDirectory()) walk(p); else if (e.name.endsWith(".jsonl")) { try { if (statSync(p).mtimeMs >= sinceMs) n += indexFile(p); } catch {} } } };
	walk(root);
	return n;
}

export type DbRow = Row & { cwd: string; file: string; name: string };
/** Rows since `from` (ms), optional repo filter (substring of cwd), each with its session's name. */
export function rowsSince(from: number, repo = ""): DbRow[] {
	const d = open();
	// Files indexed before names were kept: read the name once (only files with rows in range).
	for (const { path } of d.prepare("SELECT DISTINCT f.path FROM time_files f JOIN time_calls c ON c.file = f.path WHERE f.name IS NULL AND c.at >= ?").all(from) as { path: string }[]) d.prepare("UPDATE time_files SET name=? WHERE path=?").run(nameOf(path), path);
	const q = "SELECT c.file, c.session, c.cwd, COALESCE(f.name, '') AS name, c.at, c.tool, c.cat, c.kind, c.cmd, c.sec, c.out FROM time_calls c LEFT JOIN time_files f ON f.path = c.file WHERE c.at >= ?" + (repo ? " AND c.cwd LIKE ?" : "") + " ORDER BY c.at"; // the at index; callers group by file (the file index made this a full scan, ~60 s)
	return (repo ? d.prepare(q).all(from, `%${repo}%`) : d.prepare(q).all(from)) as any;
}

// `node plugins/health/time-store.ts [days]` indexes the real sessions once (background job; never in a test).
if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/^.*\/plugins\//, "/plugins/"))) {
	const days = Number(process.argv[2] ?? 0), t0 = Date.now();
	const n = indexAll(sessionsDir(), days ? Date.now() - days * 86400_000 : 0);
	console.log(`time index: ${n} rows in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
}
