// One 4u list on the Mac: live asks (live.json) and waiting cards (loops) as one list of small rows.
// Both stores stay shared with the phone, so acting on any device clears the row everywhere.
import { readLive } from "./live-strip.ts";
import { waitingHeads } from "./proactive-store.ts";
import { paths } from "./proactive.ts";
import { listProposals } from "./memory-proposals.ts";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** The one row that stands for every pending memory proposal (brook 11-08: they never reached him). */
export const MEMORY_ROW = "memory";
export const memoryRowText = (n: number) => `${n} memory change${n === 1 ? "" : "s"} to decide`;

export interface ForYouRow { id: string; kind: "ask" | "card" | "memory"; who: string; gist: string; full: string; source: string; due?: string; at: number; urgent: boolean }

const DAY = 86_400_000;
const short = (t: string, n: number) => { const s = t.replace(/\s+/g, " ").trim(); return s.length > n ? `${s.slice(0, n - 1)}…` : s; };
const sourceName = (s: string) => s.split(":")[0].trim();
const cut = (t: string, n: number) => t.length > n ? `${t.slice(0, n - 1)}…` : t;
const whoOf = (s: string) => (s.split(":").slice(1).join(":").trim() || s).trim();

/** Newest first, by time only. */
export function forYouRows(dir?: string, now = Date.now()): ForYouRow[] {
	const asks: ForYouRow[] = readLive(dir, now).map(a => ({ id: a.id, kind: "ask", who: a.who ?? whoOf(a.source), gist: a.gist ?? a.why, full: a.why, source: sourceName(a.source), at: Date.parse(a.at), urgent: !!a.urgent }));
	const cards: ForYouRow[] = waitingHeads(dir, now).map(({ it }) => {
		const due = it.due ? Date.parse(it.due) : NaN;
		return { id: it.id, kind: "card", who: whoOf(it.source), gist: it.title, full: it.why || it.title, source: sourceName(it.source), ...(it.due ? { due: it.due } : {}), at: Date.parse(it.at), urgent: !Number.isNaN(due) && due - now < DAY };
	});
	const props = listProposals(paths(dir).dir);
	const memory: ForYouRow[] = props.length ? [{ id: MEMORY_ROW, kind: "memory", who: "4u", gist: memoryRowText(props.length), full: memoryRowText(props.length), source: "Memory", at: Math.max(...props.map(p => Date.parse(p.at) || 0)), urgent: false }] : [];
	// Ties (same ms) keep the later-added row first.
	return [...asks, ...cards, ...memory].map((r, i) => ({ r, i })).sort((a, b) => b.r.at - a.r.at || b.i - a.i).map(x => x.r);
}

/**
 * The 4u strip's cards, the one source for the Mac strip and the phone strip (brook 11-07: iPad showed 19, Mac 3).
 * Every open loop, one row each (brook 11-09: all shown, count = open loops), in Mac strip order.
 */
export function stripCards(dir?: string, now = Date.now()): { id: string; title: string }[] {
	return forYouOrder(forYouRows(dir, now), now).filter(r => r.kind === "card").map(r => ({ id: r.id, title: r.gist }));
}

export const CHOOSE_HINT = "enter do  space mark  s show  d drop  u undo  esc";

/** Plain full detail for s: title, source, the whole text, prepared draft, latest notes. Wrapped to 72, at most 10 lines. */
export function forYouDetail(id: string, dir?: string, now = Date.now()): string[] | undefined {
	const a = readLive(dir, now).find(x => x.id === id);
	const parts: string[] = a ? [`${a.who ?? whoOf(a.source)}  ${sourceName(a.source)}`, a.why]
		: (() => { const it = waitingHeads(dir, now).find(h => h.it.id === id)?.it; if (!it) return [];
			const notes = (it.note ?? "").split("\n").filter(Boolean).slice(-3);
			return [it.title, it.source, ...(it.why && it.why !== it.title ? [it.why] : []), ...(it.prepared ? [`Prepared: ${it.prepared}`] : []), ...notes]; })();
	if (!parts.length) return undefined;
	const lines = parts.flatMap(p => { const out: string[] = []; let t = p.replace(/\s+/g, " ").trim(); while (t.length > W) { const k = t.lastIndexOf(" ", W) > 20 ? t.lastIndexOf(" ", W) : W; out.push(t.slice(0, k)); t = t.slice(k).trim(); } if (t) out.push(t); return out; });
	const head = "esc back", room = 9;
	return [head, ...(lines.length > room ? [...lines.slice(0, room - 1), cut(lines[room - 1], W - 4) + " ..."] : lines)];
}
export const REMOVED_NOTE = "removed, u undo";
const W = 72;

export const SHOWN = 1;

/** Rows newer than this show inline; older open ones fold into one quiet "+N older" line. */
export const RECENT_MS = DAY;
/** At most this many inline rows, so the strip never floods the screen. */
export const RECENT_MAX = 3;

// "马超 (Gray)" reads as 马超: the name, not a cut-off alias.
const nameOf = (who: string) => who.replace(/\s*[(（][^)）]*[)）]?\s*$/, "").trim() || who;
const dateOnly = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d.trim());
const ymd = (t: Date) => `${t.getFullYear()}-${t.getMonth() + 1}-${t.getDate()}`;
/** A date-only due ends that local day. */
const dueAt = (d: string) => { if (dateOnly(d)) { const [y, m, dd] = d.trim().split("-").map(Number); return new Date(y, m - 1, dd, 23, 59, 59, 999).getTime(); } return Date.parse(d); };
/** Today group: under 24 h old, or due later today (whatever its age). */
const isToday = (r: ForYouRow, now: number) => !isOverdue(r, now) && (now - r.at < RECENT_MS || (!!r.due && !Number.isNaN(dueAt(r.due)) && ymd(new Date(dueAt(r.due))) === ymd(new Date(now))));
/** Overdue cards and urgent asks (due today or someone blocked on brook now) lead the strip. */
export const isOverdue = (r: ForYouRow, now: number) => (r.kind === "ask" && r.urgent) || !!r.due && !Number.isNaN(dueAt(r.due)) && dueAt(r.due) < now;
/** "overdue", "due today 18:00" (or "due today" for a date), else "due <as written>". */
export function dueText(due: string, now: number): string {
	const at = dueAt(due);
	if (Number.isNaN(at)) return `due ${short(due, 16)}`;
	if (at < now) return "overdue";
	if (ymd(new Date(at)) === ymd(new Date(now))) { const t = new Date(at); return dateOnly(due) ? "due today" : `due today ${String(t.getHours()).padStart(2, "0")}:${String(t.getMinutes()).padStart(2, "0")}`; }
	return `due ${short(due, 16)}`;
}
// 4u's own cards carry no sender: the text alone (brook 11-03).
const whoPart = (r: ForYouRow) => { const n = nameOf(r.who); return /^(for you|4u)$/i.test(n) ? "" : `${short(n, 12)}  `; };
const rowLine = (r: ForYouRow, now: number) => `${whoPart(r)}${short(r.gist, 48)}${r.due ? `, ${dueText(r.due, now)}` : r.kind === "ask" && r.urgent ? ", urgent" : ""}`;

/**
 * No header (brook 11-03). Every open row gets its own line (brook 11-08: no "+N older" counter), in forYouOrder:
 * overdue, today, older. Only Pi's widget room caps it: past STRIP_MAX rows the last line says "+N more".
 * Choosing (↓): the popup with every open card (forYouPopup). Folded: one quiet "4u N" line.
 */
export function forYouLines(rows: ForYouRow[], selected?: string, folded = false, removed = false, now = Date.now(), marks: string[] = [], confirm?: number): string[] | undefined {
	if (!rows.length) return removed ? [REMOVED_NOTE] : undefined;
	const at = rows.findIndex(r => r.id === selected), sel = rows[at];
	if (sel) return forYouPopup(rows, sel.id, removed, now, marks, confirm);
	if (folded) return [`4u ${rows.length}${removed ? `   ${REMOVED_NOTE}` : ""}`];
	const order = forYouOrder(rows, now), shown = order.slice(0, STRIP_MAX), more = order.length - shown.length;
	const tail = [more ? `+${more} more` : "", removed ? REMOVED_NOTE : ""].filter(Boolean).join("   ");
	const lines = shown.map(r => cut(rowLine(r, now), W));
	if (tail) lines[lines.length - 1] = `${cut(rowLine(shown[shown.length - 1], now), Math.max(16, W - tail.length - 3))}   ${tail}`;
	return lines;
}
/** The Mac strip drawn from the one screen part (core/screen-state.ts ForYouPart), the same rows every screen gets:
 * folded is "4u N"; open, each row's text in part order, capped at STRIP_MAX with "+N more". Choosing uses forYouPopup. */
export function stripPartLines(part: { count: number; folded: boolean; rows: { text: string }[] } | undefined, removed = false): string[] | undefined {
	if (!part?.rows.length) return removed ? [REMOVED_NOTE] : undefined;
	if (part.folded) return [`4u ${part.rows.length}${removed ? `   ${REMOVED_NOTE}` : ""}`];
	const shown = part.rows.slice(0, STRIP_MAX), more = part.rows.length - shown.length;
	const tail = [more ? `+${more} more` : "", removed ? REMOVED_NOTE : ""].filter(Boolean).join("   ");
	const lines = shown.map(r => cut(r.text, W));
	if (tail) lines[lines.length - 1] = `${cut(shown[shown.length - 1].text, Math.max(16, W - tail.length - 3))}   ${tail}`;
	return lines;
}
/** Pi shows at most 10 widget lines: the two rules plus 8 rows. */
export const STRIP_MAX = 8;

/** Overdue, then the last 24 h (newest first), then older: the order ↓ walks and the popup groups. */
export function forYouOrder(rows: ForYouRow[], now = Date.now()): ForYouRow[] {
	const g = (r: ForYouRow) => isOverdue(r, now) ? 0 : isToday(r, now) ? 1 : 2;
	return rows.map((r, i) => ({ r, i })).sort((a, b) => g(a.r) - g(b.r) || a.i - b.i).map(x => x.r);
}

/** A thin dim rule that sets the strip apart from the todo list above it (brook 11-03). */
export const STRIP_RULE = `\x1b[2m${"─".repeat(W)}\x1b[22m`;
/** The same rule at the pane's full width, like the input box line (brook 11-05). */
export const stripRule = (width: number) => `\x1b[2m${"─".repeat(Math.max(1, width))}\x1b[22m`;
/** Pi shows at most 10 widget lines ("... (widget truncated)" after): the rule, at most 8 rows, the keys line. */
export const POPUP_ROOM = 8;

/**
 * ↓ (brook 11-03): every open card at once, grouped "Overdue", "Today", "Older", the selected one marked "›".
 * Arrows move, Enter does it, s shows, d removes, Esc closes. Long lists scroll around the selection.
 */
export function forYouPopup(rows: ForYouRow[], selected: string, removed = false, now = Date.now(), marks: string[] = [], confirm?: number): string[] {
	const order = forYouOrder(rows, now), body: { text: string; id?: string }[] = [];
	const groups: [string, ForYouRow[]][] = [[order.some(r => r.kind === "ask" && r.urgent) ? "Urgent" : "Overdue", order.filter(r => isOverdue(r, now))], ["Today", order.filter(r => isToday(r, now))], ["Older", order.filter(r => !isOverdue(r, now) && !isToday(r, now))]];
	for (const [name, list] of groups) if (list.length) { body.push({ text: name }); for (const r of list) body.push({ text: rowLine(r, now), id: r.id }); }
	const at = Math.max(0, body.findIndex(b => b.id === selected));
	const start = body.length <= POPUP_ROOM ? 0 : Math.min(Math.max(0, at - Math.floor(POPUP_ROOM / 2)), body.length - POPUP_ROOM);
	const mark = (id: string) => marks.includes(id) ? "✓" : " ";
	const win = body.slice(start, start + POPUP_ROOM);
	// A group name with no row under it on screen is noise: drop a trailing one.
	if (win.length && !win.at(-1)!.id) win.pop();
	const lines = win.map(b => b.id ? cut(`${b.id === selected ? "›" : " "}${mark(b.id)} ${b.text}`, W) : b.text);
	const keys = confirm ? `Drop ${confirm}? y/n` : removed ? REMOVED_NOTE : marks.length ? `${marks.length} marked   enter do all  space mark  d drop  esc` : CHOOSE_HINT;
	return [...lines, keys];
	// Choosing keeps the resting height when it can, so the input does not jump: the selected row's full text, the keys, blanks.
	const pick = [cut(`${at + 1}/${rows.length}  ${sel.full.replace(/\s+/g, " ").trim()}`, W), removed ? REMOVED_NOTE : CHOOSE_HINT];
	// Same height as at rest: the pick replaces the first lines; the rest stay as they were (no blank lines).
	return folded ? pick : rest_.length <= pick.length ? pick : [...pick, ...rest_.slice(pick.length)];
}

/** ctrl+\\ (Mac) or the fold chevron (phone) folds the 4u strip; one marker file, so both fold together. */
const foldFile = (dir?: string) => join(paths(dir).dir, "list-folded");
export const readFolded = (dir?: string) => existsSync(foldFile(dir));
export const setFolded = (on: boolean, dir?: string) => { if (on) writeFileSync(foldFile(dir), ""); else rmSync(foldFile(dir), { force: true }); };
export const toggleFolded = (dir?: string) => setFolded(!readFolded(dir), dir);

/**
 * The 4u strip as both screens draw it (brook 11-09: "we do have 3 4u items ... it only showed 2 cards"):
 * every open row (asks, cards, the memory row) in Mac order, each with the Mac's own line text; folded is shared.
 */
export interface StripRow { id: string; kind: ForYouRow["kind"]; text: string; /** The sender part of text (drawn bold), "" for 4u's own rows. */ who: string; urgent?: boolean; verb?: "do" }
export function forYouStrip(dir?: string, now = Date.now()): { count: number; folded: boolean; rows: StripRow[] } {
	const live = new Map(readLive(dir, now).map(a => [a.id, a]));
	const rows = forYouOrder(forYouRows(dir, now), now).map(r => ({ id: r.id, kind: r.kind, text: rowLine(r, now), who: whoPart(r).trim(), ...(r.urgent ? { urgent: true } : {}), ...(live.get(r.id)?.verb ? { verb: live.get(r.id)!.verb } : {}) }));
	return { count: rows.length, folded: readFolded(dir), rows };
}
