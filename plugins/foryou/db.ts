// brook 11-20: 4u's one store. ~/.pix/proactive/foryou.db (node:sqlite, WAL). Three tables:
//   messages  every new message a round read, with the round's verdict (pass/drop) and the item it went to
//   items     THE list: the strip is `items where status = 'open'`
//   rounds    one row per 10-min round: counts, errors, model latency
// plus `sources` (last good read per source, for health) and `meta` (one-time migration marker).
// inbox.jsonl and live.json are no longer written; they stay on disk as read-only backups (docs/data-model.md).
import { DatabaseSync } from "node:sqlite";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { paths, parseInbox } from "./proactive.ts";

export interface DbItem {
	id: string; title: string; status: "open" | "done"; urgency: number; draft: string; owner: string; owner_cwd: string;
	source: string; source_key: string; source_keys: string[]; who: string; verb: string; refs: string[];
	why: string; action: string; how_to_read: string; note: string; prepared_at: string; extra: Record<string, unknown>;
	created: string; closed: string; closed_why: string; updated: string;
}
export interface Round {
	id: number; started: string; ended: string; sources_read: number; msgs_read: number; passed: number; dropped: number;
	items_open: number; added: number; merged: number; closed: number; errors: { source: string; error: string }[];
	model: string; model_ms: number; prompt_chars: number; dry: number;
}

const dbs = new Map<string, DatabaseSync>();
export const dbPath = (dir?: string) => join(paths(dir).dir, "foryou.db");

export function db(dir?: string): DatabaseSync {
	const p = dbPath(dir);
	let d = dbs.get(p);
	if (d) return d;
	mkdirSync(paths(dir).dir, { recursive: true });
	d = new DatabaseSync(p);
	d.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
		CREATE TABLE IF NOT EXISTS messages(id TEXT, source TEXT, source_key TEXT, time TEXT, sender TEXT, text TEXT, verdict TEXT, item_id TEXT, round INTEGER, PRIMARY KEY(source_key, id));
		CREATE TABLE IF NOT EXISTS items(id TEXT PRIMARY KEY, title TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open', urgency INTEGER NOT NULL DEFAULT 0, draft TEXT NOT NULL DEFAULT '',
			owner TEXT NOT NULL DEFAULT '', owner_cwd TEXT NOT NULL DEFAULT '', source TEXT NOT NULL DEFAULT '', source_key TEXT NOT NULL DEFAULT '', source_keys TEXT NOT NULL DEFAULT '[]',
			who TEXT NOT NULL DEFAULT '', verb TEXT NOT NULL DEFAULT '', refs TEXT NOT NULL DEFAULT '[]', created TEXT NOT NULL, closed TEXT NOT NULL DEFAULT '', closed_why TEXT NOT NULL DEFAULT '', updated TEXT NOT NULL DEFAULT '');
		CREATE INDEX IF NOT EXISTS items_open ON items(status, created);
		CREATE TABLE IF NOT EXISTS rounds(id INTEGER PRIMARY KEY AUTOINCREMENT, started TEXT, ended TEXT, sources_read INTEGER, msgs_read INTEGER, passed INTEGER, dropped INTEGER,
			items_open INTEGER, added INTEGER, merged INTEGER, closed INTEGER, errors TEXT, model TEXT, model_ms INTEGER, prompt_chars INTEGER, dry INTEGER DEFAULT 0);
		CREATE TABLE IF NOT EXISTS sources(source_key TEXT PRIMARY KEY, name TEXT, last_ok TEXT, last_error TEXT, error_at TEXT);
		CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY, v TEXT);`);
	// brook 11-20: keep every old field (why, action, howToRead, the prepared draft, the dated notes); extra holds the rest (choices, button, project, due, line).
	const cols = new Set((d.prepare("PRAGMA table_info(items)").all() as any[]).map(c => c.name));
	for (const [c, def] of [["why", "''"], ["action", "''"], ["how_to_read", "''"], ["note", "''"], ["prepared_at", "''"], ["extra", "'{}'"]]) if (!cols.has(c)) d.exec(`ALTER TABLE items ADD COLUMN ${c} TEXT NOT NULL DEFAULT ${def}`);
	dbs.set(p, d);
	migrateOld(dir, d);
	return d;
}
export function closeDb(dir?: string) { const p = dbPath(dir); dbs.get(p)?.close(); dbs.delete(p); }

const row = (r: any): DbItem => ({ ...r, source_keys: JSON.parse(r.source_keys || "[]"), refs: JSON.parse(r.refs || "[]"), extra: JSON.parse(r.extra || "{}") });
const now = () => new Date().toISOString();

export const openItems = (dir?: string): DbItem[] => (db(dir).prepare("SELECT * FROM items WHERE status='open' ORDER BY created DESC").all() as any[]).map(row);
export const allItems = (dir?: string): DbItem[] => (db(dir).prepare("SELECT * FROM items ORDER BY created").all() as any[]).map(row);
export const getItem = (id: string, dir?: string): DbItem | undefined => { const r = db(dir).prepare("SELECT * FROM items WHERE id=?").get(id); return r ? row(r) : undefined; };

export interface NewItem { title: string; source: string; sourceKey?: string; who?: string; verb?: string; refs?: string[]; urgency?: number; draft?: string; id?: string; created?: string;
	why?: string; action?: string; howToRead?: string; note?: string; preparedAt?: string; extra?: Record<string, unknown> }
export function insertItem(a: NewItem, dir?: string): DbItem {
	const id = a.id ?? randomUUID().slice(0, 8), t = a.created ?? now(), key = a.sourceKey ?? "";
	db(dir).prepare("INSERT INTO items(id,title,status,urgency,draft,source,source_key,source_keys,who,verb,refs,created,updated) VALUES(?,?,'open',?,?,?,?,?,?,?,?,?,?)")
		.run(id, a.title.replace(/\s+/g, " ").trim().slice(0, 400), a.urgency ? 1 : 0, a.draft ?? "", a.source.slice(0, 80), key, JSON.stringify(key ? [key] : []), (a.who ?? "").slice(0, 30), a.verb ?? "", JSON.stringify((a.refs ?? []).map(String).slice(0, 40)), t, t);
	db(dir).prepare("UPDATE items SET why=?, action=?, how_to_read=?, note=?, prepared_at=?, extra=? WHERE id=?").run(a.why ?? "", a.action ?? "", a.howToRead ?? "", a.note ?? "", a.preparedAt ?? "", JSON.stringify(a.extra ?? {}), id);
	return getItem(id, dir)!;
}
/** Append a dated note line (the loop's progress log). */
export function setNote(id: string, note: string, dir?: string): boolean {
	return Number(db(dir).prepare("UPDATE items SET note=?, updated=? WHERE id=? AND status='open'").run(note.slice(-20000), now(), id).changes) > 0;
}
export function setTitle(id: string, title: string, dir?: string): boolean {
	return Number(db(dir).prepare("UPDATE items SET title=?, updated=? WHERE id=? AND status='open'").run(title.replace(/\s+/g, " ").trim().slice(0, 400), now(), id).changes) > 0;
}
/** Merge: more messages (and maybe another chat) on an open item. */
export function mergeInto(id: string, o: { sourceKey?: string; refs?: string[]; title?: string; urgency?: number }, dir?: string): boolean {
	const it = getItem(id, dir);
	if (!it || it.status !== "open") return false;
	const keys = [...new Set([...it.source_keys, ...(o.sourceKey ? [o.sourceKey] : [])])], refs = [...new Set([...it.refs, ...(o.refs ?? [])])].slice(-40);
	db(dir).prepare("UPDATE items SET source_keys=?, refs=?, title=?, urgency=?, updated=? WHERE id=?").run(JSON.stringify(keys), JSON.stringify(refs), (o.title?.trim() || it.title).slice(0, 400), Math.max(it.urgency, o.urgency ?? 0), now(), id);
	return true;
}
export function closeItem(id: string, why: string, dir?: string): boolean {
	return Number(db(dir).prepare("UPDATE items SET status='done', closed=?, closed_why=?, updated=? WHERE id=? AND status='open'").run(now(), (why || "closed").slice(0, 200), now(), id).changes) > 0;
}
export function reopenItem(id: string, dir?: string): boolean {
	return Number(db(dir).prepare("UPDATE items SET status='open', closed='', closed_why='', updated=? WHERE id=? AND status='done'").run(now(), id).changes) > 0;
}
export function setOwner(id: string, owner: string, cwd = "", dir?: string): boolean {
	return Number(db(dir).prepare("UPDATE items SET owner=?, owner_cwd=?, updated=? WHERE id=? AND status='open'").run(owner, cwd, now(), id).changes) > 0;
}
export function setDraft(id: string, draft: string, dir?: string): boolean {
	return Number(db(dir).prepare("UPDATE items SET draft=?, prepared_at=?, updated=? WHERE id=? AND status='open'").run(draft.slice(0, 4000), now(), now(), id).changes) > 0;
}
/** Close every open item on one chat (brook replied there, or its comments were resolved). */
export function closeByKey(sourceKey: string, why: string, dir?: string, before?: string): number {
	const ids = openItems(dir).filter(i => i.source_key === sourceKey && (!before || i.created <= before)).map(i => i.id);
	for (const id of ids) closeItem(id, why, dir);
	return ids.length;
}

export function saveMessages(msgs: { id: string; source: string; sourceKey: string; time: string; sender: string; text: string; verdict: string; itemId?: string }[], round: number, dir?: string) {
	const st = db(dir).prepare("INSERT OR REPLACE INTO messages(id,source,source_key,time,sender,text,verdict,item_id,round) VALUES(?,?,?,?,?,?,?,?,?)");
	for (const m of msgs) st.run(m.id, m.source, m.sourceKey, m.time, m.sender, m.text.slice(0, 4000), m.verdict, m.itemId ?? "", round);
}
export function startRound(dir?: string, dry = false): number {
	return Number(db(dir).prepare("INSERT INTO rounds(started, dry) VALUES(?, ?)").run(now(), dry ? 1 : 0).lastInsertRowid);
}
export function endRound(id: number, r: Omit<Round, "id" | "started" | "ended" | "dry">, dir?: string) {
	db(dir).prepare("UPDATE rounds SET ended=?, sources_read=?, msgs_read=?, passed=?, dropped=?, items_open=?, added=?, merged=?, closed=?, errors=?, model=?, model_ms=?, prompt_chars=? WHERE id=?")
		.run(now(), r.sources_read, r.msgs_read, r.passed, r.dropped, r.items_open, r.added, r.merged, r.closed, JSON.stringify(r.errors), r.model, r.model_ms, r.prompt_chars, id);
}
export const lastRounds = (n = 5, dir?: string): Round[] => (db(dir).prepare("SELECT * FROM rounds ORDER BY id DESC LIMIT ?").all(n) as any[]).map(r => ({ ...r, errors: JSON.parse(r.errors || "[]") }));

export function sourceOk(sourceKey: string, name: string, dir?: string, at = now()) {
	db(dir).prepare("INSERT INTO sources(source_key,name,last_ok) VALUES(?,?,?) ON CONFLICT(source_key) DO UPDATE SET name=excluded.name, last_ok=excluded.last_ok").run(sourceKey, name, at);
}
export function sourceFailed(sourceKey: string, name: string, error: string, dir?: string, at = now()) {
	db(dir).prepare("INSERT INTO sources(source_key,name,last_error,error_at) VALUES(?,?,?,?) ON CONFLICT(source_key) DO UPDATE SET name=excluded.name, last_error=excluded.last_error, error_at=excluded.error_at").run(sourceKey, name, error.slice(0, 300), at);
}
export const sourceRows = (dir?: string): { source_key: string; name: string; last_ok: string | null; last_error: string | null; error_at: string | null }[] => db(dir).prepare("SELECT * FROM sources ORDER BY name").all() as any;
/** brook 11-20: a source that failed and has had no good read for over an hour is a health problem. */
export function staleSources(dir?: string, nowMs = Date.now(), hours = 1): { text: string; since: string }[] {
	return sourceRows(dir).filter(s => s.error_at && (!s.last_ok || s.last_ok < s.error_at) && nowMs - Date.parse(s.last_ok ?? s.error_at) > hours * 3_600_000)
		.map(s => ({ text: `${s.name}: no good read for ${Math.round((nowMs - Date.parse(s.last_ok ?? s.error_at!)) / 3_600_000)} h (${s.last_error})`, since: s.last_ok ?? s.error_at! }));
}

/** One time: open items in inbox.jsonl and rows in live.json become items. The old files are only read, never changed. */
const KNOWN = new Set(["id", "at", "title", "why", "action", "howToRead", "prepared", "preparedAt", "note", "source", "sourceKey", "refs", "status", "session", "sessionCwd", "who"]);
/** An old inbox Item as a new item, every field kept (unknown ones in extra). */
export function fromOld(i: any): NewItem & { id: string } {
	const extra = Object.fromEntries(Object.entries(i).filter(([k]) => !KNOWN.has(k)));
	return { id: i.id, title: i.title ?? "", source: i.source ?? "", sourceKey: i.sourceKey ?? "", refs: i.refs, created: i.at, who: i.who?.name ?? (typeof i.who === "string" ? i.who : undefined),
		why: i.why ?? "", action: i.action ?? "", howToRead: i.howToRead ?? "", draft: i.prepared ?? "", preparedAt: i.preparedAt ?? "", note: i.note ?? "", extra };
}
function migrateOld(dir: string | undefined, d: DatabaseSync) {
	if (d.prepare("SELECT v FROM meta WHERE k='migrated'").get()) return;
	const P = paths(dir), live = join(P.dir, "live.json");
	let n = 0;
	if (existsSync(P.inbox)) for (const i of parseInbox(readFileSync(P.inbox, "utf8")).filter(i => i.status === "pending" || i.status === "onit")) {
		insertItem(fromOld(i), dir);
		if (i.status === "onit") setOwner(i.id, i.session || "session", i.sessionCwd ?? "", dir);
		n++;
	}
	try {
		for (const a of JSON.parse(readFileSync(live, "utf8")) as any[]) if (a?.id && !getItem(a.id, dir)) {
			insertItem({ id: a.id, title: a.gist ?? a.why, why: a.why ?? "", source: a.source ?? "", sourceKey: a.sourceKey, who: a.who, verb: a.verb, refs: a.refs, urgency: a.urgent ? 1 : 0, created: a.at }, dir); n++;
		}
	} catch { /* no live.json */ }
	d.prepare("INSERT INTO meta(k,v) VALUES('migrated', ?)").run(JSON.stringify({ at: now(), items: n }));
}
