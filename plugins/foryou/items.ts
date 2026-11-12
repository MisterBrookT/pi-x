// brook 11-10 ("simple is greatest"): a 4u item is text, a source and maybe refs. Two things happen to it: brook
// comments on it (Enter puts the text in the input) or it is removed (× or the foryou tool). No statuses, lines,
// buttons, owners or levels. Stored in inbox.jsonl (title = the text) so the daemon, the hub and auto-close keep one file.
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { appendInbox } from "./inbox-log.ts";
import { join } from "node:path";
import { clearLive } from "./live-strip.ts";
import { parseInbox, paths, type Item } from "./proactive.ts";
import { loopEvent } from "./proactive-store.ts";
import { isBacklog } from "./source-rules.ts";

export interface FlatItem { id: string; at: string; text: string; source: string; refs?: string[]; sourceKey?: string }

const read = (dir?: string): Item[] => { const f = paths(dir).inbox; return existsSync(f) ? parseInbox(readFileSync(f, "utf8")) : []; };
const append = (dir: string | undefined, line: Record<string, unknown>) => appendInbox(line, dir);
const open = (i: Item) => i.status === "pending" || i.status === "onit";
const flat = (i: Item): FlatItem => ({ id: i.id, at: i.at, text: i.title, source: i.source, ...(i.refs?.length ? { refs: i.refs } : {}), ...(i.sourceKey ? { sourceKey: i.sourceKey } : {}) });

/** Every item on brook's list, newest first. Items 4u or a session made on its own (no person's message) are
 *  in the backlog instead (brook 11-12). */
export function listItems(dir?: string): FlatItem[] {
	return read(dir).filter(i => open(i) && !isBacklog(i)).reverse().map(flat);
}
/** 4u's and sessions' own items (source 4u / For you / Pi / "… session", no chat): kept, not on brook's list. */
export function backlogItems(dir?: string): FlatItem[] {
	return read(dir).filter(i => open(i) && isBacklog(i)).reverse().map(flat);
}

export function addItem(a: { text: string; source: string; refs?: string[]; sourceKey?: string; quiet?: boolean }, dir?: string, now = new Date()): FlatItem | undefined {
	const text = a.text?.replace(/\s+/g, " ").trim(), source = a.source?.trim();
	if (!text || !source) return undefined;
	const it = { id: Math.random().toString(16).slice(2, 10), at: now.toISOString(), title: text.slice(0, 400), why: "", action: "", source: source.slice(0, 80), sourceKey: a.sourceKey ?? "", howToRead: "", refs: (a.refs ?? []).map(String).slice(0, 20), status: "pending", ...(a.quiet ? { quiet: true } : {}) };
	append(dir, it);
	loopEvent({ id: it.id, status: it.status, title: it.title }, "created");
	if (it.sourceKey) clearLive(it.sourceKey, dir);
	return flat(it as Item);
}

export function updateItem(id: string, text: string, dir?: string): boolean {
	const t = text?.replace(/\s+/g, " ").trim();
	if (!t || !read(dir).some(i => i.id === id && open(i))) return false;
	append(dir, { id, title: t.slice(0, 400), at_status: new Date().toISOString() });
	return true;
}

/** Removed, never erased: the inbox keeps the line with why; restoreItem brings it back. */
export function removeItem(id: string, why: string, dir?: string): boolean {
	const it = read(dir).find(i => i.id === id && open(i));
	if (!it) return false;
	const line = { id, status: "dismissed", closedWhy: (why || "removed").slice(0, 200), at_status: new Date().toISOString() };
	append(dir, line);
	loopEvent(line);
	if (it.sourceKey) clearLive(it.sourceKey, dir);
	return true;
}

export function restoreItem(id: string, dir?: string): boolean {
	if (!read(dir).some(i => i.id === id && i.status === "dismissed")) return false;
	append(dir, { id, status: "pending", at_status: new Date().toISOString() });
	return true;
}

/** One-time move to flat items (brook 11-10): open loops become items (title + latest note); lines.json and the old
 *  inbox are copied to dated backups and never deleted. Closed loops stay as history. Append-only (one writer,
 *  brook 11-10): each open loop gets one line that sets the flat fields and nulls the old ones; nothing is rewritten. */
export function migrateFlat(dir?: string, now = new Date()): { migrated: number } {
	const P = paths(dir), mark = join(P.dir, "flat-migrated");
	if (existsSync(mark) || !existsSync(P.inbox)) return { migrated: 0 };
	const day = now.toISOString().slice(0, 10);
	const backups = ["lines.json", "inbox.jsonl"];
	for (const f of backups) { const src = join(P.dir, f); if (existsSync(src)) copyFileSync(src, join(P.dir, `${f}.${day}.bak`)); }
	const keep = new Set(["id", "at", "title", "why", "action", "source", "sourceKey", "howToRead", "refs", "status", "quiet", "at_status"]);
	const out: Record<string, unknown>[] = [];
	for (const i of read(dir).filter(open)) {
		const last = String(i.note ?? "").split("\n").filter(Boolean).at(-1)?.replace(/^- (\d{4}-\d{2}-\d{2}: )?/, "").trim();
		const text = last && last !== i.title ? `${i.title}: ${last}` : i.title;
		const drop = Object.fromEntries(Object.keys(i).filter(k => !keep.has(k)).map(k => [k, null]));
		out.push({ ...drop, id: i.id, title: text.slice(0, 400), why: "", action: "", sourceKey: i.sourceKey ?? "", howToRead: "", refs: i.refs ?? [], status: "pending" });
	}
	appendInbox(out, dir);
	writeFileSync(mark, now.toISOString());
	return { migrated: out.length };
}
