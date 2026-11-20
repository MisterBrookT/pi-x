// Live strip: asks that reached 4u while brook was mid-thread with it. The page shows them as a small
// strip in the 4u chat ("Noel asks for the CSV": Reply now / Show / Later) instead of holding them silently.
import { isMe, type Msg, type Source } from "./proactive.ts";
import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { paths } from "./proactive.ts";
import { closeByKey, closeItem, getItem, insertItem, mergeInto, openItems, reopenItem, type DbItem } from "./db.ts";

export interface LiveAsk { id: string; at: string; source: string; sourceKey: string; why: string; /** Short sender name. */ who?: string; /** "do": a task (review comment), shown as Do instead of Reply now. */ verb?: "do"; /** Item ids in this row (docs comment ids). */ refs?: string[]; /** Short English gist ("asks for the October CSV"); `why` is the fallback. */ gist?: string; /** Due today or someone blocked on him now: the strip marks it. */ urgent?: boolean }
// brook 11-20: rows live in foryou.db items (db.ts); live.json is a read-only backup. A row = an open item.
const file = (dir?: string) => join(paths(dir).dir, "live.json");
/** Kept for callers; items no longer expire by age (an open item stays until handled). */
export const LIVE_MS = 3 * 3_600_000;
export const DO_MS = 20 * 60_000;
const toAsk = (i: DbItem): LiveAsk => ({ id: i.id, at: i.created, source: i.source, sourceKey: i.source_key, why: i.title, ...(i.who ? { who: i.who } : {}), ...(i.verb === "do" ? { verb: "do" as const } : {}), ...(i.refs.length ? { refs: i.refs } : {}), gist: i.title, ...(i.urgency ? { urgent: true } : {}) });
/** Ask rows: open items made from a person's message (they carry who; docs rows carry verb), oldest first. Items 4u or a session added are cards. */
export function readLive(dir?: string, _now = Date.now()): LiveAsk[] {
	return openItems(dir).filter(i => i.who || i.verb).reverse().map(toAsk);
}

/** Later (×) holds that chat off the strip this long, so a re-forward does not bring it straight back. */
export const LATER_MS = 3 * 3_600_000;
const heldFile = (dir?: string) => join(paths(dir).dir, "live-held.json");
const readHeld = (dir?: string): Record<string, number> => { try { return JSON.parse(readFileSync(heldFile(dir), "utf8")); } catch { return {}; } };

/** One open row per chat: a newer ask from the same chat updates that row. */
export function addLive(dir: string | undefined, a: Omit<LiveAsk, "id" | "at">, now = Date.now()): LiveAsk {
	const title = (a.gist ?? a.why).replace(/\s+/g, " ").slice(0, 160);
	const ghost: LiveAsk = { id: randomUUID().slice(0, 8), at: new Date(now).toISOString(), ...a, why: a.why.replace(/\s+/g, " ").slice(0, 160) };
	if (now - (readHeld(dir)[a.sourceKey] ?? -Infinity) < LATER_MS) return ghost;
	const same = openItems(dir).find(i => i.source_key === a.sourceKey);
	if (same) { mergeInto(same.id, { refs: a.refs, title, urgency: a.urgent ? 1 : 0 }, dir); return toAsk(getItem(same.id, dir)!); }
	return toAsk(insertItem({ id: ghost.id, created: ghost.at, title, source: a.source, sourceKey: a.sourceKey, who: a.who || a.source.split(":").slice(1).join(":").trim() || a.source, verb: a.verb, refs: a.refs, urgency: a.urgent ? 1 : 0 }, dir));
}
export function takeLive(id: string, dir?: string, later = false, now = Date.now()): LiveAsk | undefined {
	const it = getItem(id, dir);
	if (!it || it.status !== "open") return undefined;
	closeItem(id, later ? "brook ×" : "acted", dir);
	if (later && it.source_key) { const h = Object.fromEntries(Object.entries(readHeld(dir)).filter(([, t]) => now - t < LATER_MS)); h[it.source_key] = now; const f = heldFile(dir), t = `${f}.${process.pid}.tmp`; writeFileSync(t, JSON.stringify(h)); renameSync(t, f); }
	return toAsk(it);
}
export const liveExists = (dir?: string) => existsSync(file(dir));

/** What 4u is told when brook taps a strip button. Close only removes it from the strip. */
export function livePrompt(a: LiveAsk, verb: "reply" | "show"): string {
	if (verb === "reply" && a.verb === "do") return `[4u: brook tapped Do] ${a.source} (source key ${a.sourceKey}): ${a.gist ?? a.why}. Handle it now: hand each comment to the session that owns that work (website comments: news-docs) or do it, then tell him briefly.`;
	return verb === "reply"
		? `[4u: brook tapped Reply now] ${a.source} (source key ${a.sourceKey}): ${a.gist ?? a.why}. Draft the reply for this ask now and show it to him.`
		: `[4u: brook tapped Show] ${a.source} (source key ${a.sourceKey}): ${a.gist ?? a.why}. Show him the messages of this ask, briefly.`;
}

/** Handled elsewhere (his own reply, a loop made or closed, 4u acted): drop that chat's rows. */
export function clearLive(sourceKey: string, dir?: string): number {
	// Only that chat's ask rows (from a message, with a sender); cards made for the chat stay.
	const ids = openItems(dir).filter(i => i.source_key === sourceKey && (i.who || i.verb)).map(i => i.id);
	for (const id of ids) closeItem(id, "handled", dir);
	return ids.length;
}

/** "Do all": one 4u turn for every row. Rows stay until handled (auto-clear) so nothing vanishes unseen. */
export function doAllPrompt(list: LiveAsk[]): string {
	return `[4u: brook tapped Do all] Handle every waiting ask now, per his rules: reply (routine, in an existing thread), route it to the session on that work, or make a card when he must decide. Use the loops tool for that chat (create / done / drop) so each one clears from the strip.
${list.map((a, i) => `${i + 1}. ${a.who ? `${a.who}: ` : ""}${a.gist ?? a.why} — ${a.source} (source key ${a.sourceKey})`).join("\n")}`;
}

/** "2026-10-28 17:08" (local, chat tools) or ISO -> ms; NaN when unknown. */
const msgMs = (t: string, tz = -new Date().getTimezoneOffset() / 60) => {
	const m = t.match(/^(\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d)(?::(\d\d))?$/);
	return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] ?? 0)) - tz * 3_600_000 : Date.parse(t);
};

/**
 * Any message as brook (typed, or sent by an agent as him) after the ask a row is about: the row is handled.
 * The ask = the last message from someone else at or before the row was made (msgs are oldest first).
 */
export function repliedSince(msgs: Msg[], sourceKey: string, me: string, dir?: string, tz?: number): boolean {
	const rows = readLive(dir).filter(a => a.sourceKey === sourceKey);
	if (!rows.length) return false;
	const made = Math.max(...rows.map(a => Date.parse(a.at)));
	let ask = -1;
	msgs.forEach((m, i) => { if (!isMe(m.sender, me) && msgMs(m.time, tz) <= made) ask = i; });
	if (ask < 0 || !msgs.slice(ask + 1).some(m => isMe(m.sender, me))) return false;
	return closeByKey(sourceKey, "brook replied", dir) > 0;
}

/** Chats with a live row that this tick does not already fetch (Feishu and WeChat; source key "kind:id"). */
export function liveSourcesToCheck(rows: LiveAsk[], fetched: Source[]): Source[] {
	const have = new Set(fetched.map(s => `${s.kind}:${s.id}`)), out = new Map<string, Source>();
	for (const a of rows) {
		const [kind, ...rest] = a.sourceKey.split(":"), id = rest.join(":");
		if (!id || have.has(a.sourceKey) || !/^(feishu|wechat)$/.test(kind)) continue;
		out.set(a.sourceKey, { kind, id, name: a.source });
	}
	return [...out.values()];
}

/** Rows whose items are all closed (e.g. every comment resolved) are done: drop them. Returns how many. */
export function clearClosed(sourceKey: string, open: (ref: string) => boolean, dir?: string): number {
	const done = readLive(dir).filter(a => a.sourceKey === sourceKey && a.refs?.length && !a.refs.some(open));
	for (const a of done) closeItem(a.id, "comments resolved", dir);
	return done.length;
}

/** What makes a docs comment "new" to 4u: its id plus status, note and text. Same fingerprint = already sent. */
export const commentPrint = (m: { id: string; text: string; resolved?: boolean }) => `${m.text.length}:${m.resolved ? 1 : 0}:${[...m.text].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7)}`;

/** brook 11-09: every x is logged, never said in the 4u chat. One line per close in decisions.jsonl; the weekly review reads it. */
export function logDecision(e: { id: string; title: string; source: string; sourceKey?: string; action: string }, dir?: string, now = Date.now()): void {
	try { appendFileSync(join(paths(dir).dir, "decisions.jsonl"), JSON.stringify({ at: new Date(now).toISOString(), ...e }) + "\n"); } catch {}
}
/** Drop a live ask on brook's word: off the strip, kept in live-dropped.jsonl so it can be brought back. */
/** hold: also keep that chat off the strip for LATER_MS (the × Close), so a re-forward does not bring it straight back. */
export function dropLive(id: string, dir?: string, now = Date.now(), hold = false): LiveAsk | undefined {
	const a = takeLive(id, dir, hold, now);
	if (a) { appendFileSync(join(paths(dir).dir, "live-dropped.jsonl"), JSON.stringify({ droppedAt: new Date(now).toISOString(), ...a }) + "\n"); logDecision({ id: a.id, title: String((a as any).gist ?? a.why ?? ""), source: a.source, sourceKey: a.sourceKey, action: "close" }, dir, now); }
	return a;
}
/** Bring a dropped live ask back (newest drop of that id). */
export function restoreLive(id: string, dir?: string): LiveAsk | undefined {
	return reopenItem(id, dir) ? toAsk(getItem(id, dir)!) : undefined;
}
