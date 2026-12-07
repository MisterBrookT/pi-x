// brook 11-20: 4u's one store. ~/.phi/proactive/foryou.db (node:sqlite, WAL). The only other 4u file is config.json
// (hand-edited settings, incl. per-chat show/mute `rules`). Tables:
//   items     THE list: the strip is `items where status = 'open'`; closed rows keep closed_why (restore = reopen)
//   messages  every new message a round read, with the round's verdict (pass/drop), the item it went to, brook's feedback
//   rounds    one row per 10-min round: counts, errors, health problems, model latency, the prompt and raw reply
//   sources   per source: read cursor, last good read, last error, failures in a row
//   lines     brook's lines of work (kestrel, phd…): name, the model's short memory, active|retired, merged_into
//   people    who brook deals with: name, aliases (other names, Feishu/WeChat ids), background, last connection (people.ts)
//   meta      a few global values (last tick, weekly review, memory seen, last prune)
// Pruned daily: messages after 30 days, round prompt/raw after 30 days, rounds after 90 days (prune()).
import { DatabaseSync } from "node:sqlite";
import { existsSync, mkdirSync, readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { paths, parseInbox } from "./proactive.ts";

export interface DbItem {
	id: string; title: string; status: "open" | "done"; urgency: number; owner: string; owner_cwd: string;
	source: string; source_key: string; source_keys: string[]; who: string; verb: string; refs: string[];
	/** count, last_seen (health items), by (the adding session), lineOp. */ extra: Record<string, unknown>;
	created: string; closed: string; closed_why: string; updated: string; expires: string; line: string;
}
export interface Round {
	id: number; started: string; ended: string; sources_read: number; msgs_read: number; passed: number; dropped: number;
	items_open: number; added: number; merged: number; closed: number; errors: { source: string; error: string }[];
	model: string; model_ms: number; prompt_chars: number; dry: number; problems: { text: string; since: string }[];
}

/** Card-era columns, dropped on open (brook 12-05). */
export const DROPPED = ["draft", "why", "action", "how_to_read", "note", "prepared_at"];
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
		CREATE TABLE IF NOT EXISTS items(id TEXT PRIMARY KEY, title TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open', urgency INTEGER NOT NULL DEFAULT 0,
			owner TEXT NOT NULL DEFAULT '', owner_cwd TEXT NOT NULL DEFAULT '', source TEXT NOT NULL DEFAULT '', source_key TEXT NOT NULL DEFAULT '', source_keys TEXT NOT NULL DEFAULT '[]',
			who TEXT NOT NULL DEFAULT '', verb TEXT NOT NULL DEFAULT '', refs TEXT NOT NULL DEFAULT '[]', created TEXT NOT NULL, closed TEXT NOT NULL DEFAULT '', closed_why TEXT NOT NULL DEFAULT '', updated TEXT NOT NULL DEFAULT '');
		CREATE INDEX IF NOT EXISTS items_open ON items(status, created);
		CREATE TABLE IF NOT EXISTS rounds(id INTEGER PRIMARY KEY AUTOINCREMENT, started TEXT, ended TEXT, sources_read INTEGER, msgs_read INTEGER, passed INTEGER, dropped INTEGER,
			items_open INTEGER, added INTEGER, merged INTEGER, closed INTEGER, errors TEXT, model TEXT, model_ms INTEGER, prompt_chars INTEGER, dry INTEGER DEFAULT 0);
		CREATE TABLE IF NOT EXISTS sources(source_key TEXT PRIMARY KEY, name TEXT, last_ok TEXT, last_error TEXT, error_at TEXT);
		CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY, v TEXT);
		CREATE TABLE IF NOT EXISTS chat_rules(source_key TEXT PRIMARY KEY, rule TEXT NOT NULL CHECK(rule IN ('show','mute')));`);
	// brook 12-05 (B v2): an item is one row: text, source, source_key, refs, created/closed/closed_why, status, owner, extra
	// (count, last_seen). The old card columns were empty since 11-25 and are dropped here (in place, no copy).
	const cols = new Set((d.prepare("PRAGMA table_info(items)").all() as any[]).map(c => c.name));
	if (!cols.has("extra")) d.exec("ALTER TABLE items ADD COLUMN extra TEXT NOT NULL DEFAULT '{}'");
	for (const c of DROPPED) if (cols.has(c)) d.exec(`ALTER TABLE items DROP COLUMN ${c}`);
	// brook 11-20 (minimal model): cursors, health and the round's prompt/raw moved in from state.json, health.json, judgments.jsonl.
	const add = (t: string, c: string, def: string) => { if (!(d!.prepare(`PRAGMA table_info(${t})`).all() as any[]).some(x => x.name === c)) d!.exec(`ALTER TABLE ${t} ADD COLUMN ${c} ${def}`); };
	add("sources", "cursor_id", "TEXT"); add("sources", "cursor_time", "TEXT"); add("sources", "seen", "TEXT"); add("sources", "fails", "INTEGER NOT NULL DEFAULT 0"); add("sources", "fail_since", "TEXT");
	add("rounds", "problems", "TEXT"); add("rounds", "prompt", "TEXT"); add("rounds", "raw", "TEXT");
	add("messages", "feedback", "TEXT NOT NULL DEFAULT ''");
	// brook 11-20: model-decided expiry (ISO, '' = stays until done) and the round prompt's hash (prompt.md version).
	add("items", "expires", "TEXT NOT NULL DEFAULT ''"); add("rounds", "prompt_hash", "TEXT");
	// brook 11-20: lines (categories of his work), decided by the model; items/sources point at a line id; rounds log line ops.
	d.exec("CREATE TABLE IF NOT EXISTS lines(id TEXT PRIMARY KEY, name TEXT NOT NULL, memory TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'active', created TEXT NOT NULL, merged_into TEXT NOT NULL DEFAULT '')");
	add("items", "line", "TEXT NOT NULL DEFAULT ''"); add("sources", "line", "TEXT NOT NULL DEFAULT ''"); add("rounds", "lines", "TEXT");
	// brook 12-01: people (who brook deals with), 4u writes them directly. people_alias = one row per name/id, for indexed lookups.
	d.exec(`CREATE TABLE IF NOT EXISTS people(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, aliases TEXT NOT NULL DEFAULT '[]', background TEXT NOT NULL DEFAULT '',
			last_at TEXT NOT NULL DEFAULT '', last_note TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL);
		CREATE UNIQUE INDEX IF NOT EXISTS people_name ON people(name COLLATE NOCASE);
		CREATE TABLE IF NOT EXISTS people_alias(alias TEXT NOT NULL COLLATE NOCASE, person_id INTEGER NOT NULL, PRIMARY KEY(alias, person_id));
		CREATE INDEX IF NOT EXISTS people_alias_person ON people_alias(person_id);`);
	seedLines(d);
	migrate1205(d);
	dbs.set(p, d);
	migrateOld(dir, d);
	return d;
}
/** One-time seed of the first lines (names only; the model writes their memory and makes new ones). Obvious sources get a line. */
export const SEED_LINES = ["kestrel", "phd", "phi", "personal"];
function seedLines(d: DatabaseSync) {
	if (d.prepare("SELECT v FROM meta WHERE k='lines_seeded'").get()) return;
	const t = now();
	for (const n of SEED_LINES) d.prepare("INSERT OR IGNORE INTO lines(id,name,memory,status,created) VALUES(?,?,'','active',?)").run(n, n, t);
	d.prepare("UPDATE sources SET line='kestrel' WHERE line='' AND name LIKE '%Kestrel%'").run();
	d.prepare("UPDATE sources SET line='phd' WHERE line='' AND (name LIKE '%数据分析%' OR name LIKE '%VAI%' OR name LIKE '%实验室%' OR name LIKE '%课题组%')").run();
	d.prepare("INSERT INTO meta(k,v) VALUES('lines_seeded', ?)").run(t);
}
export interface Line { id: string; name: string; memory: string; status: "active" | "retired"; created: string; merged_into: string; open: number; closed: number }
export const activeLines = (dir?: string): Line[] => db(dir).prepare(`SELECT l.*, (SELECT count(*) FROM items i WHERE i.line=l.id AND i.status='open') AS open,
	(SELECT count(*) FROM items i WHERE i.line=l.id AND i.status='done') AS closed FROM lines l WHERE status='active' ORDER BY created, id`).all() as any;
export const getLine = (id: string, dir?: string): Line | undefined => db(dir).prepare("SELECT * FROM lines WHERE id=?").get(id) as any;
/** A line id or name the model gave -> the active line's id ('' = none). */
export function lineId(ref: string | undefined, dir?: string): string {
	const r = (ref ?? "").trim().toLowerCase();
	if (!r) return "";
	return (db(dir).prepare("SELECT id FROM lines WHERE status='active' AND (lower(id)=? OR lower(name)=?)").get(r, r) as any)?.id ?? "";
}
export const setItemLine = (id: string, line: string, dir?: string): boolean => Number(db(dir).prepare("UPDATE items SET line=?, updated=? WHERE id=?").run(line, now(), id).changes) > 0;
export const sourceLine = (sourceKey: string, dir?: string): string => (db(dir).prepare("SELECT line FROM sources WHERE source_key=?").get(sourceKey) as any)?.line ?? "";
export const setSourceLine = (sourceKey: string, line: string, dir?: string) => { db(dir).prepare("INSERT INTO sources(source_key,name,line) VALUES(?,'',?) ON CONFLICT(source_key) DO UPDATE SET line=excluded.line").run(sourceKey, line); };
const slug = (n: string) => n.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "").slice(0, 30) || "line";
/** A line op as applied, with what undo needs. */
export type LineOp =
	| { op: "create"; id: string; name: string; memory: string }
	| { op: "retire"; id: string; why: string }
	| { op: "merge"; from: string; into: string; items: string[]; sources: string[] }
	| { op: "update_memory"; id: string; memory: string; before: string };
export function createLine(name: string, memory: string, dir?: string): LineOp | undefined {
	const n = name.replace(/\s+/g, " ").trim().slice(0, 40);
	if (!n || lineId(n, dir)) return undefined;
	let id = slug(n); for (let k = 2; getLine(id, dir); k++) id = `${slug(n)}-${k}`;
	db(dir).prepare("INSERT INTO lines(id,name,memory,status,created) VALUES(?,?,?,'active',?)").run(id, n, memory.slice(0, 600), now());
	return { op: "create", id, name: n, memory: memory.slice(0, 600) };
}
export function retireLine(id: string, why: string, dir?: string): LineOp | undefined {
	return Number(db(dir).prepare("UPDATE lines SET status='retired' WHERE id=? AND status='active'").run(id).changes) ? { op: "retire", id, why } : undefined;
}
/** Merge: from's items (all) and sources move into `into`; from is retired with merged_into. */
export function mergeLines(from: string, into: string, dir?: string): LineOp | undefined {
	if (!from || !into || from === into || !getLine(into, dir) || getLine(into, dir)!.status !== "active" || getLine(from, dir)?.status !== "active") return undefined;
	const d = db(dir), items = (d.prepare("SELECT id FROM items WHERE line=?").all(from) as any[]).map(r => r.id), sources = (d.prepare("SELECT source_key FROM sources WHERE line=?").all(from) as any[]).map(r => r.source_key);
	d.prepare("UPDATE items SET line=? WHERE line=?").run(into, from); d.prepare("UPDATE sources SET line=? WHERE line=?").run(into, from);
	d.prepare("UPDATE lines SET status='retired', merged_into=? WHERE id=?").run(into, from);
	return { op: "merge", from, into, items, sources };
}
export function setLineMemory(id: string, memory: string, dir?: string): LineOp | undefined {
	const l = getLine(id, dir);
	if (!l || l.status !== "active") return undefined;
	db(dir).prepare("UPDATE lines SET memory=? WHERE id=?").run(memory.slice(0, 600), id);
	return { op: "update_memory", id, memory: memory.slice(0, 600), before: l.memory };
}
/** Undo a line op (brook × on its strip item). */
export function undoLineOp(o: LineOp, dir?: string) {
	const d = db(dir);
	if (o.op === "create") { d.prepare("UPDATE items SET line='' WHERE line=?").run(o.id); d.prepare("UPDATE sources SET line='' WHERE line=?").run(o.id); d.prepare("DELETE FROM lines WHERE id=?").run(o.id); }
	else if (o.op === "retire") d.prepare("UPDATE lines SET status='active' WHERE id=?").run(o.id);
	else if (o.op === "merge") {
		d.prepare("UPDATE lines SET status='active', merged_into='' WHERE id=?").run(o.from);
		for (const i of o.items) d.prepare("UPDATE items SET line=? WHERE id=?").run(o.from, i);
		for (const s of o.sources) d.prepare("UPDATE sources SET line=? WHERE source_key=?").run(o.from, s);
	} else d.prepare("UPDATE lines SET memory=? WHERE id=?").run(o.before, o.id);
}
export const lineOpTitle = (o: LineOp, dir?: string): string => {
	const n = (id: string) => getLine(id, dir)?.name ?? id;
	return o.op === "create" ? `new line: ${o.name}` : o.op === "retire" ? `line retired: ${n(o.id)} (${o.why})` : o.op === "merge" ? `line merged: ${n(o.from)} into ${n(o.into)}` : `line note: ${n(o.id)}: ${o.memory}`;
};
/** The quiet strip item for a line op: who 4u; brook's × on it undoes the op (closeItem). Gone by itself after a day. */
export function lineOpItem(o: LineOp, dir?: string, at = Date.now()): DbItem {
	return insertItem({ title: lineOpTitle(o, dir), source: "4u", sourceKey: `line:${o.op === "merge" ? o.into : o.id}`, who: "4u", line: o.op === "merge" ? o.into : o.id, extra: { lineOp: o }, expires: new Date(at + 86_400_000).toISOString() }, dir);
}

export function closeDb(dir?: string) { const p = dbPath(dir); dbs.get(p)?.close(); dbs.delete(p); }

const row = (r: any): DbItem => ({ ...r, source_keys: JSON.parse(r.source_keys || "[]"), refs: JSON.parse(r.refs || "[]"), extra: JSON.parse(r.extra || "{}") });
const now = () => new Date().toISOString();

export const openItems = (dir?: string): DbItem[] => (db(dir).prepare("SELECT * FROM items WHERE status='open' ORDER BY created DESC").all() as any[]).map(row);
export const allItems = (dir?: string): DbItem[] => (db(dir).prepare("SELECT * FROM items ORDER BY created").all() as any[]).map(row);
export const getItem = (id: string, dir?: string): DbItem | undefined => { const r = db(dir).prepare("SELECT * FROM items WHERE id=?").get(id); return r ? row(r) : undefined; };

export interface NewItem { title: string; source: string; sourceKey?: string; who?: string; verb?: string; refs?: string[]; urgency?: number; id?: string; created?: string;
	extra?: Record<string, unknown>; expires?: string; line?: string }
export function insertItem(a: NewItem, dir?: string): DbItem {
	const id = a.id ?? randomUUID().slice(0, 8), t = a.created ?? now(), key = a.sourceKey ?? "";
	db(dir).prepare("INSERT INTO items(id,title,status,urgency,source,source_key,source_keys,who,verb,refs,created,updated,extra,expires,line) VALUES(?,?,'open',?,?,?,?,?,?,?,?,?,?,?,?)")
		.run(id, a.title.replace(/\s+/g, " ").trim().slice(0, 400), a.urgency ? 1 : 0, a.source.slice(0, 80), key, JSON.stringify(key ? [key] : []), (a.who ?? "").slice(0, 30), a.verb ?? "", JSON.stringify((a.refs ?? []).map(String).slice(0, 40)), t, t, JSON.stringify(a.extra ?? {}), a.expires ?? "", a.line ?? "");
	return getItem(id, dir)!;
}
/** Replace an open item's text and extra (the health runner's upsert). */
export function setTitleExtra(id: string, title: string, extra: Record<string, unknown>, dir?: string): boolean {
	return Number(db(dir).prepare("UPDATE items SET title=?, extra=?, updated=? WHERE id=? AND status='open'").run(title.replace(/\s+/g, " ").trim().slice(0, 400), JSON.stringify(extra), now(), id).changes) > 0;
}
export function setTitle(id: string, title: string, dir?: string): boolean {
	return Number(db(dir).prepare("UPDATE items SET title=?, updated=? WHERE id=? AND status='open'").run(title.replace(/\s+/g, " ").trim().slice(0, 400), now(), id).changes) > 0;
}
/** Merge: more messages (and maybe another chat) on an open item. */
export function mergeInto(id: string, o: { sourceKey?: string; refs?: string[]; title?: string; urgency?: number; expires?: string }, dir?: string): boolean {
	const it = getItem(id, dir);
	if (!it || it.status !== "open") return false;
	const keys = [...new Set([...it.source_keys, ...(o.sourceKey ? [o.sourceKey] : [])])], refs = [...new Set([...it.refs, ...(o.refs ?? [])])].slice(-40);
	db(dir).prepare("UPDATE items SET source_keys=?, refs=?, title=?, urgency=?, updated=? WHERE id=?").run(JSON.stringify(keys), JSON.stringify(refs), (o.title?.trim() || it.title).slice(0, 400), Math.max(it.urgency, o.urgency ?? 0), now(), id);
	if (o.expires !== undefined) setExpires(id, o.expires, dir);
	return true;
}
export function closeItem(id: string, why: string, dir?: string): boolean {
	// brook 11-20: × on a line-op item undoes the op; the close (why "brook × (undid line op)") is his feedback in the next prompts.
	const it = /^brook/.test(why) ? getItem(id, dir) : undefined, op = it?.status === "open" ? it.extra?.lineOp as LineOp | undefined : undefined;
	if (op) { undoLineOp(op, dir); why = `${why} (undid line op)`; }
	return Number(db(dir).prepare("UPDATE items SET status='done', closed=?, closed_why=?, updated=? WHERE id=? AND status='open'").run(now(), (why || "closed").slice(0, 200), now(), id).changes) > 0;
}
/** Set (or clear with '') when an open item stops mattering; the model decides it in the round. */
export function setExpires(id: string, expires: string, dir?: string): boolean {
	return Number(db(dir).prepare("UPDATE items SET expires=?, updated=? WHERE id=? AND status='open'").run(expires, now(), id).changes) > 0;
}
/** brook 11-20: close every open item whose expires has passed (closed_why 'expired'). Mechanical, no other rule. */
export function expireItems(dir?: string, at = now()): string[] {
	const ids = (db(dir).prepare("SELECT id FROM items WHERE status='open' AND expires != '' AND expires <= ?").all(at) as any[]).map(r => r.id as string);
	for (const id of ids) closeItem(id, "expired", dir);
	return ids;
}
/** The last n messages that fed an item (oldest first), for the round prompt. */
export const itemMessages = (id: string, n = 3, dir?: string): { id: string; time: string; sender: string; text: string }[] =>
	(db(dir).prepare("SELECT id, time, sender, text FROM messages WHERE item_id=? ORDER BY time DESC LIMIT ?").all(id, n) as any[]).reverse();
/** brook's last n closed items (newest first): examples of what he does and does not want. */
export const recentClosed = (n = 30, dir?: string, before?: string, line?: string): DbItem[] =>
	(db(dir).prepare("SELECT * FROM items WHERE status='done' AND closed != '' AND (? IS NULL OR closed <= ?) AND (? IS NULL OR line = ?) ORDER BY closed DESC LIMIT ?").all(before ?? null, before ?? null, line ?? null, line ?? null, n) as any[]).map(row);
export function reopenItem(id: string, dir?: string): boolean {
	return Number(db(dir).prepare("UPDATE items SET status='open', closed='', closed_why='', updated=? WHERE id=? AND status='done'").run(now(), id).changes) > 0;
}
export function setOwner(id: string, owner: string, cwd = "", dir?: string): boolean {
	return Number(db(dir).prepare("UPDATE items SET owner=?, owner_cwd=?, updated=? WHERE id=? AND status='open'").run(owner, cwd, now(), id).changes) > 0;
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
export const lastRounds = (n = 5, dir?: string): Round[] => (db(dir).prepare("SELECT * FROM rounds ORDER BY id DESC LIMIT ?").all(n) as any[]).map(r => ({ ...r, errors: JSON.parse(r.errors || "[]"), problems: JSON.parse(r.problems || "[]") }));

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

/** Small global values: last tick, weekly review, memory seen, last prune, wechat fetch streaks, parity day. */
export const getMeta = (k: string, dir?: string): string | undefined => (db(dir).prepare("SELECT v FROM meta WHERE k=?").get(k) as any)?.v ?? undefined;
export const setMeta = (k: string, v: string, dir?: string) => { db(dir).prepare("INSERT INTO meta(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v").run(k, v); };

/** Read cursor of one source: the last message id and time seen, and (docs comments) the seen fingerprints. */
export interface Cursor { id?: string; time?: string; seen?: string }
export function getCursor(sourceKey: string, dir?: string): Cursor {
	const r = db(dir).prepare("SELECT cursor_id, cursor_time, seen FROM sources WHERE source_key=?").get(sourceKey) as any;
	return r ? { ...(r.cursor_id ? { id: r.cursor_id } : {}), ...(r.cursor_time ? { time: r.cursor_time } : {}), ...(r.seen ? { seen: r.seen } : {}) } : {};
}
export function setCursor(sourceKey: string, c: Cursor, dir?: string, name = "") {
	db(dir).prepare("INSERT INTO sources(source_key,name,cursor_id,cursor_time,seen) VALUES(?,?,?,?,?) ON CONFLICT(source_key) DO UPDATE SET cursor_id=coalesce(excluded.cursor_id,cursor_id), cursor_time=coalesce(excluded.cursor_time,cursor_time), seen=coalesce(excluded.seen,seen), name=coalesce(nullif(excluded.name,''),name)")
		.run(sourceKey, name, c.id ?? null, c.time ?? null, c.seen ?? null);
}

/** Health per source name (trackHealth's state): failures in a row, since when, the short error. Rows keyed by name. */
export interface Problem { source: string; since: string; times: number; error: string }
export function healthState(dir?: string): Record<string, Problem> {
	const out: Record<string, Problem> = {};
	for (const r of db(dir).prepare("SELECT name, fails, fail_since, last_error FROM sources WHERE fails > 0").all() as any[]) out[r.name] = { source: r.name, since: r.fail_since ?? "", times: r.fails, error: r.last_error ?? "" };
	return out;
}
export function saveHealth(next: Record<string, Problem>, keyOf: (name: string) => string, dir?: string) {
	const d = db(dir);
	d.prepare("UPDATE sources SET fails=0, fail_since=NULL WHERE fails > 0").run();
	for (const p of Object.values(next)) d.prepare("INSERT INTO sources(source_key,name,fails,fail_since,last_error) VALUES(?,?,?,?,?) ON CONFLICT(source_key) DO UPDATE SET name=excluded.name, fails=excluded.fails, fail_since=excluded.fail_since, last_error=excluded.last_error")
		.run(keyOf(p.source), p.source, p.times, p.since, p.error.slice(0, 300));
}
/** Last good read per source kind (WeChat, Feishu…), for the silence watch. */
export function seenByKind(kindOf: (name: string) => string, dir?: string): Record<string, string> {
	const out: Record<string, string> = {};
	for (const s of sourceRows(dir)) { const k = s.name ? kindOf(s.name) : ""; if (k && s.last_ok && (!out[k] || s.last_ok > out[k])) out[k] = s.last_ok; }
	return out;
}
/** What the health line shows: the problems of the last finished (not dry) round. */
export function lastProblems(dir?: string): { text: string; since: string }[] {
	const r = db(dir).prepare("SELECT problems FROM rounds WHERE ended IS NOT NULL AND dry=0 AND problems IS NOT NULL ORDER BY id DESC LIMIT 1").get() as any;
	try { return JSON.parse(r?.problems ?? "[]"); } catch { return []; }
}
export function setRoundTrace(id: number, t: { prompt?: string; raw?: string; problems?: unknown; promptHash?: string; lines?: LineOp[] }, dir?: string) {
	db(dir).prepare("UPDATE rounds SET prompt=coalesce(?,prompt), raw=coalesce(?,raw), problems=coalesce(?,problems), prompt_hash=coalesce(?,prompt_hash), lines=coalesce(?,lines) WHERE id=?").run(t.prompt ?? null, t.raw ?? null, t.problems === undefined ? null : JSON.stringify(t.problems), t.promptHash ?? null, t.lines === undefined ? null : JSON.stringify(t.lines), id);
}

/** brook's word on what a round did with a chat's messages: "should-pass" (incl. brought back) or "noise". */
export function setFeedback(round: number, sourceKey: string, label: string, dir?: string): number {
	return Number(db(dir).prepare("UPDATE messages SET feedback=? WHERE round=? AND source_key=?").run(label, round, sourceKey).changes);
}
export const messagesSince = (since: string, dir?: string): { id: string; source: string; source_key: string; time: string; sender: string; text: string; verdict: string; item_id: string; round: number; feedback: string; at: string }[] =>
	db(dir).prepare("SELECT m.*, coalesce(r.started,'') AS at FROM messages m LEFT JOIN rounds r ON r.id=m.round WHERE coalesce(r.started,'') >= ? ORDER BY m.round DESC, m.source_key").all(since) as any;
/** Items brook closed himself (× / drop) since a time: the weekly review's "he keeps closing X". */
export const closedByBrook = (since: string, dir?: string): DbItem[] =>
	(db(dir).prepare("SELECT * FROM items WHERE status='done' AND closed >= ? AND closed_why LIKE 'brook%'").all(since) as any[]).map(row);

/** brook 11-20: messages after 30 days, a round's prompt/raw after 30 days, rounds after 90 days. */
export function prune(dir?: string, nowMs = Date.now()): { messages: number; traces: number; rounds: number } {
	const d = db(dir), ago = (days: number) => new Date(nowMs - days * 86_400_000).toISOString();
	const messages = Number(d.prepare("DELETE FROM messages WHERE round IN (SELECT id FROM rounds WHERE started < ?)").run(ago(30)).changes);
	const traces = Number(d.prepare("UPDATE rounds SET prompt=NULL, raw=NULL WHERE started < ? AND (prompt IS NOT NULL OR raw IS NOT NULL)").run(ago(30)).changes);
	const rounds = Number(d.prepare("DELETE FROM rounds WHERE started < ?").run(ago(90)).changes);
	return { messages, traces, rounds };
}

/** One time, on a new db: open items in an old inbox.jsonl and rows in live.json become items (the 11-20 cutover; a no-op once
 *  those files are in legacy-<date>/). The old files are only read, never changed. */
// The card fields (why, action, howToRead, prepared, preparedAt, note) are dropped with their columns (brook 12-05).
const KNOWN = new Set(["id", "at", "title", "why", "action", "howToRead", "prepared", "preparedAt", "note", "source", "sourceKey", "refs", "status", "session", "sessionCwd", "who"]);
/** An old inbox Item as a new item, every field kept (unknown ones in extra). */
function fromOld(i: any): NewItem & { id: string } {
	const extra = Object.fromEntries(Object.entries(i).filter(([k]) => !KNOWN.has(k)));
	return { id: i.id, title: i.title ?? "", source: i.source ?? "", sourceKey: i.sourceKey ?? "", refs: i.refs, created: i.at, who: i.who?.name ?? (typeof i.who === "string" ? i.who : undefined),
		extra };
}
function migrateOld(dir: string | undefined, d: DatabaseSync) {
	if (d.prepare("SELECT v FROM meta WHERE k='migrated'").get()) return;
	const P = paths(dir), live = join(P.dir, "live.json"), inbox = join(P.dir, "inbox.jsonl");
	let n = 0;
	if (existsSync(inbox)) for (const i of parseInbox(readFileSync(inbox, "utf8")).filter(i => i.status === "pending" || i.status === "onit")) {
		insertItem(fromOld(i), dir);
		if (i.status === "onit") setOwner(i.id, i.session || "session", i.sessionCwd ?? "", dir);
		n++;
	}
	try {
		for (const a of JSON.parse(readFileSync(live, "utf8")) as any[]) if (a?.id && !getItem(a.id, dir)) {
			insertItem({ id: a.id, title: a.gist ?? a.why, source: a.source ?? "", sourceKey: a.sourceKey, who: a.who, verb: a.verb, refs: a.refs, urgency: a.urgent ? 1 : 0, created: a.at }, dir); n++;
		}
	} catch { /* no live.json */ }
	d.prepare("INSERT INTO meta(k,v) VALUES('migrated', ?)").run(JSON.stringify({ at: now(), items: n }));
}

// brook 12-05 (4u alerts B v2): one time, fold the old system alerts on foryou.db into the health runner's keys.
//   - Mac load items (health-load, health-sim, health-launchd-*) close as "check removed".
//   - The old self-reports get the runner's key: alert:4u-model -> health:4u-model, phi-nightly-pi -> health:pi-bump,
//     phi-nightly(-flaky|-quarantine|-git) -> health:nightly, account:<id> -> health:accounts, phi-release-* -> health:release,
//     alert:<chat> -> health:sources; phi-nightly-tests (the test-cost card, now a log line) closes as "check removed".
//   - Duplicates since 11-20 (one per health key, and the 4u line notes per line) merge into the newest row: extra.count =
//     how many there were, the others are deleted. An open one stays open (the next health run closes it if its check passes).
const RENAME: [RegExp, string | null][] = [
	[/^health-(load|sim|launchd-.*)$/, null], [/^phi-nightly-tests$/, null],
	[/^alert:4u-model$/, "health:4u-model"], [/^phi-nightly-pi$/, "health:pi-bump"], [/^phi-nightly(-flaky|-quarantine|-git)?$/, "health:nightly"],
	[/^account:/, "health:accounts"], [/^phi-release-/, "health:release"], [/^alert:/, "health:sources"],
];
export const newKey = (key: string): string | null | undefined => RENAME.find(([re]) => re.test(key))?.[1];

export function migrate1205(d: DatabaseSync, at = new Date().toISOString()): { removed: number; renamed: number; merged: number } | undefined {
	if (d.prepare("SELECT v FROM meta WHERE k='migrated_1205'").get()) return undefined;
	const r = { removed: 0, renamed: 0, merged: 0 };
	d.exec("BEGIN");
	try {
		for (const it of d.prepare("SELECT id, source_key, status FROM items WHERE source_key != ''").all() as { id: string; source_key: string; status: string }[]) {
			const k = newKey(it.source_key);
			if (k === undefined) continue;
			if (k === null) { if (it.status === "open") { d.prepare("UPDATE items SET status='done', closed=?, closed_why='check removed', updated=? WHERE id=?").run(at, at, it.id); r.removed++; } continue; }
			d.prepare("UPDATE items SET source='health', source_key=?, source_keys=? WHERE id=?").run(k, JSON.stringify([k]), it.id); r.renamed++;
		}
		const groups = d.prepare("SELECT source_key FROM items WHERE created >= '2026-11-20' AND (source_key LIKE 'health:%' OR source_key LIKE 'line:%') GROUP BY source_key HAVING count(*) > 1").all() as { source_key: string }[];
		for (const { source_key } of groups) {
			const rows = d.prepare("SELECT id, status, extra FROM items WHERE source_key=? AND created >= '2026-11-20' ORDER BY (status='open') DESC, created DESC").all(source_key) as { id: string; status: string; extra: string }[];
			const [keep, ...rest] = rows;
			let extra: Record<string, unknown> = {}; try { extra = JSON.parse(keep.extra || "{}"); } catch { /* */ }
			d.prepare("UPDATE items SET extra=? WHERE id=?").run(JSON.stringify({ ...extra, count: rows.length, last_seen: at }), keep.id);
			for (const x of rest) d.prepare("DELETE FROM items WHERE id=?").run(x.id);
			r.merged += rest.length;
		}
		d.prepare("INSERT INTO meta(k,v) VALUES('migrated_1205', ?)").run(JSON.stringify({ at, ...r }));
		d.exec("COMMIT");
	} catch (e) { d.exec("ROLLBACK"); throw e; }
	return r;
}
