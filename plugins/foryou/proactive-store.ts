// The one list, with IO. Every view (Mac 4u list, iPhone via the Remote hub)
// reads and changes items only through here, so they always agree.
import { allItems, closeItem, lastProblems, reopenItem, setOwner, type DbItem } from "./db.ts";
import { isOpen, needsYou, paths, publicItem, type Item } from "./proactive.ts";

// brook 11-20: the one list is foryou.db items (db.ts); this maps a row to the old Item shape the views use.
// Open with an owner session = "onit"; open = "pending"; closed = "done" (or "dismissed" when brook removed it).
export const asItem = (r: DbItem): Item => ({ ...(r.extra ?? {}), id: r.id, at: r.created, title: r.title, why: "", action: "", refs: r.refs, source: r.source, sourceKey: r.source_key, howToRead: "",
	status: r.status === "open" ? (r.owner ? "onit" : "pending") : /brook|removed|drop/i.test(r.closed_why) ? "dismissed" : "done",
	...(r.closed ? { at_status: r.closed } : r.updated ? { at_status: r.updated } : {}), ...(r.owner ? { session: r.owner } : {}), ...(r.owner_cwd ? { sessionCwd: r.owner_cwd } : {}),
	...(r.who ? { who: { name: r.who } } : {}), ...(r.closed_why ? { closedWhy: r.closed_why } : {}) } as Item);
const readAll = (dir?: string): Item[] => allItems(dir).map(asItem);

/** Every open loop, needs-you first then newest: what "@" in Pi offers. */
export function readOpen(dir?: string, now = Date.now()): Item[] {
	const all = readAll(dir).filter(isOpen).reverse();
	return [...all.filter(i => needsYou(i, now)), ...all.filter(i => !needsYou(i, now))];
}

/**
 * Every open loop, ungrouped: needs-you first (oldest first), then the ones a session is on.
 * The single source for the strip and the line cards, so their totals always match.
 */
export function openLoops(dir?: string, now = Date.now()): { id: string; title: string; line?: string; status: string; you: boolean; at: string; session?: string }[] {
	const open = readAll(dir).filter(isOpen);
	// Needs brook first, then the rest; each oldest first (brook 11-06).
	const oldest = (a: Item, b: Item) => Date.parse(a.at) - Date.parse(b.at);
	const you = open.filter(i => needsYou(i, now)).sort(oldest);
	const onit = open.filter(i => !needsYou(i, now)).sort(oldest);
	return [...you, ...onit].map(i => ({ id: i.id, title: i.title, ...(i.line ? { line: i.line } : {}), status: i.status, you: needsYou(i, now), at: i.at, ...(i.session ? { session: i.session } : {}) }));
}

/** What the phone's 4u page shows: loops that need brook, loops Pi is on, what closed in the last day, how many sources are watched. */
export function forYouView(dir?: string, now = Date.now(), watching = 0) {
	const P = paths(dir);
	const all = readAll(dir);
	const newest = (a: Item, b: Item) => Date.parse(b.at) - Date.parse(a.at);
	const handled = all.filter(i => !isOpen(i) && now - Date.parse(i.at_status ?? i.at) < 86_400_000).reverse().slice(0, 20);
	const onit = all.filter(i => i.status === "onit");
	const problems = lastProblems(dir);
	return {
		pending: all.filter(i => needsYou(i, now)).sort(newest).map(publicItem),
		onit: onit.sort(newest).map(publicItem),
		handled: handled.map(publicItem),
		openLoops: openLoops(dir, now),
		watching,
		problems,
	};
}

export type LoopSink = (id: string, event: string, fields: Record<string, unknown>) => void;
let loopSink: LoopSink | undefined;
/** The Phi app's event log takes loop changes through this (state-log.ts); without it (plain Pi) the list is the only record. */
export const setLoopSink = (sink: LoopSink | undefined): void => { loopSink = sink; };
/** Mirror a loop change into the one event log (state/, kind=loop). Status, line or note; other edits are not events.
 *  Skipped under tests that set no STATE_EVENTS root of their own, so the real log only gets real loops. */
export function loopEvent(line: Record<string, unknown>, event?: "created"): void {
	if (typeof line.id !== "string" || (process.env.NODE_TEST_CONTEXT && !process.env.STATE_EVENTS)) return;
	const ev = event ?? (typeof line.status === "string" ? "status" : typeof line.line === "string" ? "line" : typeof line.note === "string" ? "note" : undefined);
	if (!ev) return;
	const f: Record<string, unknown> = {};
	for (const k of ["status", "line", "title", "closedWhy"]) if (line[k] !== undefined) f[k] = line[k];
	try { loopSink?.(line.id, ev, f); } catch { /* the inbox is the record; the log is a mirror */ }
}

/** Undo a drop. */
export function restoreItem(id: string, dir?: string): boolean {
	if (!reopenItem(id, dir)) return false;
	loopEvent({ id, status: "pending" });
	return true;
}

/**
 * A Pi session takes a loop ("@" in Pi, or Do it): the loop is "on it", not done. It closes when
 * the chat shows it is finished (the judge closes it) or brook drops it.
 */
export function takeItem(id: string, session: string, dir?: string, cwd?: string): Item | undefined {
	const it = readAll(dir).find(i => i.id === id && isOpen(i));
	if (!it) return undefined;
	setOwner(id, session, cwd ?? "", dir); loopEvent({ id, status: "onit" });
	return it;
}
