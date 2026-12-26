// brook 11-10 ("simple is greatest"): a 4u item is text, a source and maybe refs. Two things happen to it: brook
// comments on it (Enter puts the text in the input) or it is removed (× or the foryou tool). No statuses, lines,
// buttons, owners or levels. Stored in foryou.db items (title = the text).
import { closeItem, db, getItem, insertItem, openItems, reopenItem, setTitle, type DbItem, type ItemOrigin } from "./db.ts";
import { locked } from "../shared/index-db.ts";
import { clearLive } from "./live-strip.ts";
import { loopEvent } from "./proactive-store.ts";
import { isBacklog } from "./source-rules.ts";

export interface FlatItem { id: string; at: string; text: string; source: string; refs?: string[]; sourceKey?: string; line?: string; /** brook 12-13: needs him now */ urgent?: boolean }

// brook 11-20: items live in foryou.db (db.ts); the list is every open item.
const flat = (i: DbItem): FlatItem => ({ id: i.id, at: i.created, text: i.title, source: i.source, ...(i.refs.length ? { refs: i.refs } : {}), ...(i.source_key ? { sourceKey: i.source_key } : {}), ...(i.line ? { line: i.line } : {}), ...(i.urgency ? { urgent: true } : {}) });
const backlog = (i: DbItem) => isBacklog({ source: i.source, sourceKey: i.source_key });

/** Every item on brook's list (the strip), newest first.
 *  Items 4u or a session made on its own are in the backlog instead (brook 11-12). */
export function listItems(dir?: string): FlatItem[] {
	return openItems(dir).filter(i => !backlog(i)).map(flat);
}
export function backlogItems(dir?: string): FlatItem[] {
	return openItems(dir).filter(backlog).map(flat);
}

export function addItem(a: { text: string; source: string; refs?: string[]; sourceKey?: string; quiet?: boolean; by?: string }, dir?: string, now = new Date(), origin?: ItemOrigin): FlatItem | undefined {
	const text = a.text?.replace(/\s+/g, " ").trim(), source = a.source?.trim();
	if (!text || !source) return undefined;
	const it = insertItem({ title: text, source, sourceKey: a.sourceKey ?? "", refs: a.refs, created: now.toISOString(), id: Math.random().toString(16).slice(2, 10), ...(a.by ? { extra: { by: a.by } } : {}) }, dir, origin);
	if (a.sourceKey) clearLive(a.sourceKey, dir);
	loopEvent({ id: it.id, status: "pending", title: it.title }, "created");
	return flat(it);
}

export function updateItem(id: string, text: string, dir?: string): boolean {
	const t = text?.replace(/\s+/g, " ").trim();
	return !!t && setTitle(id, t, dir);
}

/** Removed, never erased: the row keeps its why; restoreItem brings it back. */
export function removeItem(id: string, why: string, dir?: string): boolean {
	if (!closeItem(id, why || "removed", dir)) return false;
	loopEvent({ id, status: "dismissed", closedWhy: (why || "removed").slice(0, 200) });
	return true;
}

/** An intake item (docs/method/4u-intake.md) is not restored while its sender already opened a new one on that key:
 *  one open item per source+key. */
export function restoreItem(id: string, dir?: string): boolean {
	// Under the write lock: two processes restoring two items of one key would both see none open.
	return locked(db(dir), () => {
		const key = getItem(id, dir)?.source_key ?? "";
		if (key.startsWith("intake:") && openItems(dir).some(i => i.source_key === key)) return false;
		return reopenItem(id, dir);
	});
}

