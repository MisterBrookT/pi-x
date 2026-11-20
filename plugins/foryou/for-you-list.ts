// One 4u list on the Mac: live asks (live.json) and waiting cards (loops) as one list of small rows.
// Both stores stay shared with the phone, so acting on any device clears the row everywhere.
import { chipLabel } from "./card-prefill.ts";
import { readLive } from "./live-strip.ts";
import { listItems } from "./items.ts";
import { paths } from "./proactive.ts";
import { readFileSync } from "node:fs";

export interface ForYouRow { id: string; kind: "ask" | "card"; who: string; gist: string; full: string; source: string; at: number; /** brook 11-20: the item's line ('' = none); the strip groups rows by it. */ line?: string }

const DAY = 86_400_000;
const short = (t: string, n: number) => { const s = t.replace(/\s+/g, " ").trim(); return s.length > n ? `${s.slice(0, n - 1)}…` : s; };
const sourceName = (s: string) => s.split(":")[0].trim();
const cut = (t: string, n: number) => t.length > n ? `${t.slice(0, n - 1)}…` : t;
const whoOf = (s: string) => (s.split(":").slice(1).join(":").trim() || s).trim();

/** Newest first, by time only. */
export function forYouRows(dir?: string, now = Date.now()): ForYouRow[] {
	// brook 11-20: one list, foryou.db open items. A row from a chat (with its sender) is an "ask"; 4u's own items are "card".
	const live = new Map(readLive(dir, now).map(a => [a.id, a]));
	const rows: ForYouRow[] = listItems(dir).map(it => { const a = live.get(it.id); return a
		? { id: a.id, kind: "ask", who: a.who ?? whoOf(a.source), gist: a.gist ?? a.why, full: a.why, source: sourceName(a.source), at: Date.parse(a.at), ...(it.line ? { line: it.line } : {}) }
		: { id: it.id, kind: "card", who: "", gist: it.text, full: it.text, source: sourceName(it.source), at: Date.parse(it.at), ...(it.line ? { line: it.line } : {}) }; });
	// Ties (same ms) keep the later-added row first.
	return rows.map((r, i) => ({ r, i })).sort((a, b) => b.r.at - a.r.at || a.i - b.i).map(x => x.r);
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
		: (() => { const it = listItems(dir).find(x => x.id === id); return it ? [it.text, it.source] : []; })();
	if (!parts.length) return undefined;
	const lines = parts.flatMap(p => { const out: string[] = []; let t = p.replace(/\s+/g, " ").trim(); while (t.length > W) { const k = t.lastIndexOf(" ", W) > 20 ? t.lastIndexOf(" ", W) : W; out.push(t.slice(0, k)); t = t.slice(k).trim(); } if (t) out.push(t); return out; });
	const head = "esc back", room = 9;
	return [head, ...(lines.length > room ? [...lines.slice(0, room - 1), cut(lines[room - 1], W - 4) + " ..."] : lines)];
}
export const REMOVED_NOTE = "removed, u undo";
const W = 72;

export const SHOWN = 1;

// 4u's own cards carry no sender: the text alone (brook 11-03).
const whoPart = (r: ForYouRow) => { if (!r.who) return ""; const n = nameOf(r.who); return /^(for you|4u)$/i.test(n) ? "" : `${short(n, 12)}  `; };
const nameOf = (who: string) => who.replace(/\s*[(（][^)）]*[)）]?\s*$/, "").trim() || who;
const rowLine = (r: ForYouRow, _now?: number) => `${whoPart(r)}${short(r.gist, r.kind === "card" ? 64 : 48)}`;

/**
 * No header (brook 11-03). Every open row gets its own line (brook 11-08: no "+N older" counter), in forYouOrder:
 * newest first. Only Pi's widget room caps it: past STRIP_MAX rows the last line says "+N more".
 * Choosing (↓): the popup with every open card (forYouPopup). Folded: one quiet "4u N" line.
 */
export function forYouLines(rows: ForYouRow[], selected?: string, folded = false, removed = false, now = Date.now(), marks: string[] = [], confirm?: number): string[] | undefined {
	if (!rows.length) return removed ? [REMOVED_NOTE] : undefined;
	const at = rows.findIndex(r => r.id === selected), sel = rows[at];
	if (sel) return forYouPopup(rows, sel.id, removed, now, marks, confirm);
	void folded;  // brook 11-12: folded no longer hides rows behind "4u N"
	const order = forYouOrder(rows, now), shown = order.slice(0, stripMax()), more = order.length - shown.length;
	const tail = [more ? `+${more} more` : "", removed ? REMOVED_NOTE : ""].filter(Boolean).join("   ");
	const lines = shown.map(r => cut(rowLine(r, now), W));
	if (tail) lines[lines.length - 1] = `${cut(rowLine(shown[shown.length - 1], now), Math.max(16, W - tail.length - 3))}   ${tail}`;
	return lines;
}
/** The Mac strip drawn from the one screen part (core/screen-state.ts ForYouPart), the same rows every screen gets:
 * folded is "4u N"; open, each row's text in part order, capped at STRIP_MAX with "+N more". Choosing uses forYouPopup. */
export function stripPartLines(part: { count: number; folded: boolean; max?: number; rows: { text: string }[] } | undefined, removed = false): string[] | undefined {
	if (!part?.rows.length) return removed ? [REMOVED_NOTE] : undefined;
	// brook 11-12: no folded "4u N" line; the rows always show
	const shown = part.rows.slice(0, part.max ?? stripMax()), more = part.rows.length - shown.length;
	const tail = [more ? `+${more} more` : "", removed ? REMOVED_NOTE : ""].filter(Boolean).join("   ");
	const lines = shown.map(r => cut(r.text, W));
	if (tail) lines[lines.length - 1] = `${cut(shown[shown.length - 1].text, Math.max(16, W - tail.length - 3))}   ${tail}`;
	return lines;
}
/** Pi shows at most 10 widget lines: the two rules plus 8 rows. */
export const STRIP_MAX = 3;
/** brook 11-12: the strip row cap is config.json "stripMax" (default 3), then "+N more"; never a bare count. */
export function stripMax(dir?: string): number {
	try { const n = JSON.parse(readFileSync(paths(dir).config, "utf8")).stripMax; return Number.isInteger(n) && n >= 1 && n <= 8 ? n : STRIP_MAX; } catch { return STRIP_MAX; }
}

/** Newest first, rows of one line kept together (brook 11-20: group by line; a line sits where its newest row is). No due dates. */
export function forYouOrder(rows: ForYouRow[], _now = Date.now()): ForYouRow[] {
	const rank = new Map<string, number>();
	rows.forEach((r, i) => { const k = r.line || `#${r.id}`; if (!rank.has(k)) rank.set(k, i); });
	return rows.map((r, i) => ({ r, i })).sort((a, b) => rank.get(a.r.line || `#${a.r.id}`)! - rank.get(b.r.line || `#${b.r.id}`)! || a.i - b.i).map(x => x.r);
}

/** A thin dim rule that sets the strip apart from the todo list above it (brook 11-03). */
export const STRIP_RULE = `\x1b[2m${"─".repeat(W)}\x1b[22m`;
/** The same rule at the pane's full width, like the input box line (brook 11-05). */
export const stripRule = (width: number) => `\x1b[2m${"─".repeat(Math.max(1, width))}\x1b[22m`;
/** Pi shows at most 10 widget lines ("... (widget truncated)" after): the rule, at most 8 rows, the keys line. */
export const POPUP_ROOM = 8;

/**
 * ↓ (brook 11-03): every open row at once, flat (brook 11-10), the selected one marked "›".
 * Arrows move, Enter does it, s shows, d removes, Esc closes. Long lists scroll around the selection.
 */
export function forYouPopup(rows: ForYouRow[], selected: string, removed = false, now = Date.now(), marks: string[] = [], confirm?: number): string[] {
	const body: { text: string; id?: string }[] = forYouOrder(rows, now).map(r => ({ text: rowLine(r, now), id: r.id }));
	const at = Math.max(0, body.findIndex(b => b.id === selected));
	const start = body.length <= POPUP_ROOM ? 0 : Math.min(Math.max(0, at - Math.floor(POPUP_ROOM / 2)), body.length - POPUP_ROOM);
	const mark = (id: string) => marks.includes(id) ? "✓" : " ";
	const win = body.slice(start, start + POPUP_ROOM);
	const lines = win.map(b => b.id ? cut(`${b.id === selected ? "›" : " "}${mark(b.id)} ${b.text}`, W) : b.text);
	const keys = confirm ? `Drop ${confirm}? y/n` : removed ? REMOVED_NOTE : marks.length ? `${marks.length} marked   enter do all  space mark  d drop  esc` : CHOOSE_HINT;
	return [...lines, keys];
}

/** ctrl+\\ folds the Mac strip. brook 11-20 minimal model: no marker file; the fold lives in the Mac process and reaches
 *  the phone through the strip snapshot (folded); a tap on the phone folds the phone only. */
let folded = false;
export const readFolded = (_dir?: string) => folded;
export const setFolded = (on: boolean, _dir?: string) => { folded = on; };
export const toggleFolded = (dir?: string) => setFolded(!readFolded(dir), dir);

/**
 * The 4u strip as both screens draw it (brook 11-09: "we do have 3 4u items ... it only showed 2 cards"):
 * every open row (asks, cards) in Mac order, each with the Mac's own line text; folded is shared.
 */
export interface StripRow { id: string; kind: ForYouRow["kind"]; text: string; /** The sender part of text, "" for items. */ who: string; verb?: "do"; /** What a tap puts in the input (card-prefill.ts chipLabel). */ chip: string }
export function forYouStrip(dir?: string, now = Date.now()): { count: number; folded: boolean; max: number; rows: StripRow[] } {
	const live = new Map(readLive(dir, now).map(a => [a.id, a]));
	const rows = forYouOrder(forYouRows(dir, now), now).map(r => ({ id: r.id, kind: r.kind, text: rowLine(r, now), who: whoPart(r).trim(), chip: chipLabel(r), ...(live.get(r.id)?.verb ? { verb: live.get(r.id)!.verb } : {}) }));
	return { count: rows.length, folded: readFolded(dir), max: stripMax(dir), rows };
}
