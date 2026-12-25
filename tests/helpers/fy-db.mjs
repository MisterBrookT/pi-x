// brook 11-20: 4u items live in foryou.db. Test helpers that read and change it the way inbox.jsonl lines used to.
import { allItems, closeItem, insertItem, setOwner } from "../../plugins/foryou/db.ts";
import { asItem } from "../../plugins/foryou/proactive-store.ts";
/** Every item (open and closed) in the old Item shape: status pending / onit / done / dismissed. */
export const fyItems = dir => allItems(dir).map(asItem);
export const fyStatus = (dir, id) => fyItems(dir).find(i => i.id === id)?.status;
/** What appending {id, status: done} to inbox.jsonl used to do. */
export const fyClose = (dir, id, why = "done") => closeItem(id, why, dir);
/** What appending a new item line used to do. */
export const fyAdd = (dir, it) => insertItem({ id: it.id, title: it.title, source: it.source ?? "", sourceKey: it.sourceKey ?? "", refs: it.refs, created: it.at, draft: it.note, who: it.who?.name }, dir, { kind: "direct-prompt" });
/** Item lines by id (a later line changes the item); a line without its item is none, and the old states "later" and "waiting" read as pending. */
function parseLines(text) {
	const byId = new Map();
	for (const line of text.split("\n")) { try { const it = JSON.parse(line); if (it?.id) byId.set(it.id, { ...byId.get(it.id), ...it }); } catch { /* not an item */ } }
	return [...byId.values()].filter(i => i.title !== undefined).map(i => ["later", "waiting"].includes(i.status) ? { ...i, status: "pending" } : i);
}
/** Seed items the way an old inbox.jsonl text read (its open and on-it items); brook 12-09: foryou.db is the only store. */
export function fySeed(dir, text) {
	const KNOWN = new Set(["id", "at", "title", "why", "action", "howToRead", "prepared", "preparedAt", "note", "source", "sourceKey", "refs", "status", "session", "sessionCwd", "who"]);
	for (const i of parseLines(text).filter(i => i.status === "pending" || i.status === "onit")) {
		const extra = Object.fromEntries(Object.entries(i).filter(([k]) => !KNOWN.has(k)));
		insertItem({ id: i.id, title: i.title ?? "", source: i.source ?? "", sourceKey: i.sourceKey ?? "", refs: i.refs, created: i.at, who: i.who?.name ?? (typeof i.who === "string" ? i.who : undefined), extra }, dir, { kind: "direct-prompt" });
		if (i.status === "onit") setOwner(i.id, i.session || "session", i.sessionCwd ?? "", dir);
	}
}
