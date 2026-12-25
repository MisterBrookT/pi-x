/**
 * history: full-text search over past Pi conversation, including what compaction dropped.
 * Index (~/.phi/history.db, SQLite FTS5 trigram): only user text, assistant text and compaction summaries,
 * redacted. Tool calls, tool results, thinking, images, system prompts and custom messages are never stored;
 * a "[4u]" batch dump is kept as a one-line stub. Incremental per file by byte offset: only new complete
 * lines are read, so a 300 MB session is parsed once.
 */
import { closeSync, openSync, readdirSync, readSync, statSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { locked, openIndex } from "../shared/index-db.ts";

const SNIPPET = 300, TOTAL = 3000, READ_CAP = 4000;
/** @public used by tests via jiti */
export const sessionsDir = () => process.env.PHI_SESSIONS_DIR ?? join(homedir(), ".pi", "agent", "sessions");
const dbPath = () => process.env.PHI_HISTORY_DB ?? join(process.env.PHI_HOME ?? join(homedir(), ".phi"), "history.db");

/** Token, password and key shapes are replaced before anything is stored or shown. */
const SECRETS: [RegExp, string][] = [
	[/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, "[redacted key]"],
	[/\b(?:sk-ant-[a-z]{2,4}\d*-|sk-(?:proj-)?|ghp_|gho_|github_pat_|xox[abpsr]-|glpat-|hf_|AIza|AKIA|ASIA|ya29\.|eyJ)[A-Za-z0-9_\-.]{12,}/g, "[redacted]"],
	[/\b(Bearer|Basic)\s+[A-Za-z0-9_\-.=+/]{12,}/gi, "$1 [redacted]"],
	[/\b((?:api[_-]?key|access[_-]?key|secret(?:[_-]?key)?|client[_-]?secret|token|access[_-]?token|refresh[_-]?token|auth|password|passwd|pwd|密码|口令)["']?\s*[:=：]\s*["']?)[^\s"',;]{4,}/gi, "$1[redacted]"],
	[/(\/\/[^/\s:@]+:)[^@\s/]{3,}@/g, "$1[redacted]@"],
];
const redact = (s: string) => SECRETS.reduce((t, [re, to]) => t.replace(re, to), s);

export interface Hit { id: string; session: string; file: string; at: string; role: string; snippet: string }

let db: DatabaseSync | undefined, opened = "";
function open(): DatabaseSync {
	const p = dbPath();
	if (db && opened === p) return db;
	db?.close(); db = undefined;
	db = openIndex(p, d => d.exec(`
		CREATE TABLE IF NOT EXISTS files(path TEXT PRIMARY KEY, offset INTEGER, ino INTEGER, session TEXT, name TEXT);
		CREATE TABLE IF NOT EXISTS docs(rowid INTEGER PRIMARY KEY, file TEXT, entry TEXT, at TEXT, role TEXT, text TEXT);
		CREATE INDEX IF NOT EXISTS docs_entry ON docs(entry);
		CREATE INDEX IF NOT EXISTS docs_file ON docs(file, at);
		CREATE VIRTUAL TABLE IF NOT EXISTS fts USING fts5(text, content='docs', content_rowid='rowid', tokenize='trigram');`)); opened = p;
	return db;
}

/** The searchable text of one jsonl entry, or undefined if it is not conversation. @public */
export function entryText(e: any): { role: string; text: string } | undefined {
	if (e?.type === "compaction" && typeof e.summary === "string") return { role: "summary", text: e.summary };
	if (e?.type === "branch_summary" && typeof e.summary === "string") return { role: "summary", text: e.summary };
	if (e?.type !== "message") return;
	const m = e.message, role = m?.role;
	if (role !== "user" && role !== "assistant") return;
	const parts = typeof m.content === "string" ? [m.content] : Array.isArray(m.content) ? m.content.filter((p: any) => p?.type === "text" && typeof p.text === "string").map((p: any) => p.text) : [];
	let text = parts.join("\n").trim();
	if (!text) return;
	// 4u batch dumps (mail, loops, inbox) are long machine text: keep only their first line as a pointer.
	if (role === "user" && /^\[4u\]/.test(text)) text = text.split("\n")[0]!.slice(0, 200) + " …[batch]";
	return { role, text };
}

type Saved = { offset: number; ino: number };
type OnDisk = { size: number; ino: number };

/** Index new complete lines of one session file. Returns how many entries were added. */
export function indexFile(path: string): number {
	const d = open();
	const saved = () => d.prepare("SELECT offset, ino FROM files WHERE path=?").get(path) as Saved | undefined;
	const now = (): OnDisk | undefined => { try { return statSync(path); } catch { return undefined; } };
	const same = (row?: Saved, st?: OnDisk) => !st || (st.size === row?.offset && row.ino === st.ino);
	if (same(saved(), now())) return 0; // most files: no lock needed
	return locked(d, () => { const row = saved(), st = now(); return same(row, st) ? 0 : addNew(d, path, row, st!); });
}
function addNew(d: DatabaseSync, path: string, row: Saved | undefined, st: OnDisk): number {
	let offset = row?.offset ?? 0, session = basename(path, ".jsonl"), name: string | undefined;
	if (row && (row.ino !== st.ino || st.size < row.offset)) { // replaced or truncated: start over
		d.prepare("DELETE FROM fts WHERE rowid IN (SELECT rowid FROM docs WHERE file=?)").run(path);
		d.prepare("DELETE FROM docs WHERE file=?").run(path);
		offset = 0;
	}
	const fd = openSync(path, "r"), buf = Buffer.alloc(8 << 20);
	const ins = d.prepare("INSERT INTO docs(file, entry, at, role, text) VALUES (?,?,?,?,?)"), fts = d.prepare("INSERT INTO fts(rowid, text) VALUES (?,?)");
	let added = 0, carry: Buffer = Buffer.alloc(0), pos = offset;
	try {
		for (;;) {
			const n = readSync(fd, buf, 0, buf.length, pos);
			if (n <= 0) break;
			pos += n;
			const chunk = carry.length ? Buffer.concat([carry, buf.subarray(0, n)]) : buf.subarray(0, n);
			let start = 0;
			for (let nl = chunk.indexOf(10, start); nl !== -1; nl = chunk.indexOf(10, start)) {
				const line = chunk.subarray(start, nl); start = nl + 1; offset += line.length + 1;
				// Cheap skip of the bulk (tool results, custom messages) without parsing.
				const head = line.subarray(0, 200).toString();
				if (!/"type":"(?:message|compaction|branch_summary|session_info|session)"/.test(head) || /"role":"(?:toolResult|system)"/.test(line.subarray(0, 400).toString())) continue;
				let e: any; try { e = JSON.parse(line.toString()); } catch { continue; }
				if (e.type === "session" && e.id) { session = String(e.id); continue; }
				if (e.type === "session_info") { if (e.name) name = String(e.name); continue; }
				const t = entryText(e);
				if (!t) continue;
				const r = ins.run(path, String(e.id ?? ""), String(e.timestamp ?? ""), t.role, redact(t.text));
				fts.run(r.lastInsertRowid, redact(t.text)); added++;
			}
			carry = Buffer.from(chunk.subarray(start)); // incomplete last line waits for the next turn
		}
		d.prepare("INSERT INTO files(path, offset, ino, session, name) VALUES (?,?,?,?,?) ON CONFLICT(path) DO UPDATE SET offset=excluded.offset, ino=excluded.ino, session=coalesce(excluded.session, files.session), name=coalesce(excluded.name, files.name)")
			.run(path, offset, st.ino, session, name ?? null);
	} finally { closeSync(fd); }
	return added;
}

function allSessionFiles(root = sessionsDir()): string[] {
	const out: string[] = [];
	const walk = (dir: string) => { let es; try { es = readdirSync(dir, { withFileTypes: true }); } catch { return; } for (const e of es) { const p = join(dir, e.name); if (e.isDirectory()) walk(p); else if (e.name.endsWith(".jsonl")) out.push(p); } };
	walk(root);
	return out;
}
export const indexAll = (root = sessionsDir()) => allSessionFiles(root).reduce((n, f) => n + indexFile(f), 0);

/** FTS5 query: each word ≥3 chars as a quoted phrase (trigram cannot match shorter); AND first, OR as fallback. */
const terms = (q: string) => q.split(/\s+/).map(w => w.replace(/"/g, "")).filter(w => [...w].length >= 3);

export interface SearchOptions { query: string; files?: string[]; since?: string; until?: string; limit?: number }
export function search(o: SearchOptions): Hit[] {
	const d = open(), limit = Math.min(Math.max(o.limit ?? 5, 1), 20), words = terms(o.query);
	const where: string[] = [], args: (string | number)[] = [];
	if (o.files) { where.push(`docs.file IN (${o.files.map(() => "?").join(",") || "''"})`); args.push(...o.files); }
	if (o.since) { where.push("docs.at >= ?"); args.push(o.since); }
	if (o.until) { where.push("docs.at < ?"); args.push(o.until); }
	const extra = where.length ? ` AND ${where.join(" AND ")}` : "";
	const run = (match: string) => d.prepare(`SELECT docs.rowid, docs.file, docs.entry, docs.at, docs.role, docs.text, files.session, files.name FROM fts JOIN docs ON docs.rowid=fts.rowid LEFT JOIN files ON files.path=docs.file WHERE fts MATCH ?${extra} ORDER BY bm25(fts), docs.at DESC LIMIT ?`).all(match, ...args, limit) as any[];
	let rows: any[] = [];
	if (words.length) {
		const phrases = words.map(w => `"${w}"`);
		rows = run(phrases.join(" AND "));
		if (!rows.length && words.length > 1) rows = run(phrases.join(" OR "));
	} else if (o.query.trim()) {
		rows = d.prepare(`SELECT docs.rowid, docs.file, docs.entry, docs.at, docs.role, docs.text, files.session, files.name FROM docs LEFT JOIN files ON files.path=docs.file WHERE docs.text LIKE ?${extra} ORDER BY docs.at DESC LIMIT ?`).all(`%${o.query.trim()}%`, ...args, limit) as any[];
	}
	const per = Math.min(SNIPPET, Math.floor(TOTAL / Math.max(rows.length, 1)) - 80);
	return rows.map(r => ({ id: `${r.session ?? basename(r.file, ".jsonl")}:${r.entry}`, session: r.name ?? r.session ?? basename(r.file, ".jsonl"), file: r.file, at: r.at, role: r.role, snippet: snippet(r.text, words.length ? words : [o.query.trim()], per) }));
}

function snippet(text: string, words: string[], width: number): string {
	const flat = text.replace(/\s+/g, " "), low = flat.toLowerCase();
	let at = -1; for (const w of words) { const i = low.indexOf(w.toLowerCase()); if (i !== -1 && (at === -1 || i < at)) at = i; }
	const start = Math.max(0, (at === -1 ? 0 : at) - Math.floor(width / 3)), s = flat.slice(start, start + width);
	return (start > 0 ? "…" : "") + s + (start + width < flat.length ? "…" : "");
}

/** One message by id ("<session>:<entry>" from a search hit, or the bare entry id), capped. */
export function readEntry(id: string, offset = 0): { id: string; session: string; at: string; role: string; text: string; total: number } | undefined {
	const d = open(), [sess, entry] = id.includes(":") ? [id.slice(0, id.lastIndexOf(":")), id.slice(id.lastIndexOf(":") + 1)] : [undefined, id];
	const r = d.prepare(`SELECT docs.*, files.session, files.name FROM docs LEFT JOIN files ON files.path=docs.file WHERE docs.entry=? ${sess ? "AND (files.session=? OR files.name=?)" : ""} ORDER BY docs.at DESC LIMIT 1`).get(...(sess ? [entry, sess, sess] : [entry])) as any;
	if (!r) return;
	const text: string = r.text, part = text.slice(offset, offset + READ_CAP);
	return { id: `${r.session}:${r.entry}`, session: r.name ?? r.session, at: r.at, role: r.role, text: part + (offset + READ_CAP < text.length ? `\n…[${text.length - offset - READ_CAP} more chars: history_read offset=${offset + READ_CAP}]` : ""), total: text.length };
}

/** Files whose session id, name or file name matches (for the session filter). */
export function filesFor(session: string): string[] {
	const d = open(), s = session.toLowerCase();
	return (d.prepare("SELECT path, session, name FROM files").all() as any[]).filter(r => [r.session, r.name, basename(r.path)].some(v => v && String(v).toLowerCase().includes(s))).map(r => r.path);
}
