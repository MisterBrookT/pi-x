/**
 * Who this session waits on. brook 11-10: "one conversation per pair of sessions, like a WeChat chat.
 * If the last message is mine, I'm waiting, so checks run."
 *
 * - One wait per peer, keyed by its name. Sending starts it (or restarts its clock); any message from the peer ends it;
 *   `chat close` ends it by hand. Nothing else.
 * - Quiet checks: the session's one schedule (core/check-clock.ts, brook 11-18), shared with jobs and subagents.
 * - The peer exiting, or ending its turn without replying, wakes the sender right away.
 * Kept in ~/.pi/agent/chat/<me>/waiting.json so it survives /reload.
 */
import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { WAIT_CHECKS } from "../core/tracker.ts";

const M = 60_000;
/** @public used by tests via jiti */
export const NOTICE_MS = 10 * M;          // how long "X left" stays
/** @public used by tests via jiti */
export const IDLE_GRACE_MS = M;           // idle this long after working, with no reply -> "stopped without replying"
/** A Pix reload takes every session off the board for seconds; only a longer absence means it left. @public */
export const GONE_GRACE_MS = 3 * M;

export type Wait = { to: string; at: number; live: boolean; what?: string;
	busySeen?: boolean; idleSince?: number; goneSince?: number;
	/** The receiver ended its turn without replying: "X stopped without replying" instead of "Waiting on X". */
	stopped?: boolean };
type Notice = { to: string; text: string; at: number };
export type Waiting = { waits: Wait[]; notices: Notice[] };


export const waitingPath = (root: string, me: string) => join(root, me, "waiting.json");

export function loadWaiting(path: string): Waiting {
	try {
		const w = JSON.parse(readFileSync(path, "utf8"));
		// Old files (thread-keyed waits): keep the newest wait per peer.
		const by = new Map<string, Wait>();
		for (const x of (w.waits ?? []) as Wait[]) if (x?.to && (!by.has(x.to) || by.get(x.to)!.at <= x.at)) by.set(x.to, x);
		return { waits: [...by.values()], notices: (w.notices ?? []).filter((x: Notice) => x?.to) };
	} catch { return { waits: [], notices: [] }; }
}

export function saveWaiting(path: string, w: Waiting): void {
	mkdirSync(dirname(path), { recursive: true });
	const tmp = `${path}.${process.pid}.tmp`;
	writeFileSync(tmp, JSON.stringify(w));
	renameSync(tmp, path);
}

/** I sent to `to`: the last message is mine, so I wait ("no reply for" counts from now). */
export function sentNote(w: Waiting, n: { to: string; at?: number; message?: string; label?: string }, live: boolean): Waiting {
	const at = n.at ?? Date.now(), what = gist(n.message ?? "", n.label);
	return { waits: [...w.waits.filter(x => x.to !== n.to), { to: n.to, at, live, ...(what ? { what } : {}) }], notices: w.notices.filter(x => x.to !== n.to) };
}

/** The peer wrote to me: the last message is theirs, so I no longer wait on it. */
export function receivedNote(w: Waiting, n: { from?: string }): Waiting {
	return { waits: w.waits.filter(x => x.to !== n.from), notices: w.notices.filter(x => x.to !== n.from) };
}

/** Stop waiting by hand: one peer, or "all". */
export function closeWaits(w: Waiting, to: string): { w: Waiting; closed: Wait[] } {
	const hit = (x: { to: string }) => to === "all" || x.to === to;
	return { w: { waits: w.waits.filter(x => !hit(x)), notices: w.notices.filter(x => !hit(x)) }, closed: w.waits.filter(hit) };
}

/** Messages already in my inbox but not yet read (a reply written just before its turn ended): sender -> newest time. */
export function inboxHeard(root: string, me: string): Map<string, number> {
	const out = new Map<string, number>(), dir = join(root, me, "inbox");
	try { for (const f of readdirSync(dir)) { if (!f.endsWith(".json")) continue; try { const n = JSON.parse(readFileSync(join(dir, f), "utf8")); if (n?.from && n.at >= (out.get(n.from) ?? -Infinity)) out.set(n.from, n.at); } catch {} } } catch {}
	return out;
}

/**
 * Periodic look. `peers` maps live session name -> status (busy/idle). Returns wake-up texts for the sender:
 * the receiver gone, or the receiver back to idle after working without replying.
 */
export function tick(w: Waiting, live: Set<string> | Map<string, string>, now = Date.now(), heard: Map<string, number> = new Map()): Waiting & { wakes: string[] } {
	const status = live instanceof Map ? live : new Map([...live].map(n => [n, ""]));
	const waits: Wait[] = [], notices = w.notices.filter(x => now - x.at < NOTICE_MS), wakes: string[] = [];
	for (const x of w.waits) {
		const on = status.has(x.to), st = status.get(x.to), mins = Math.round((now - x.at) / M);
		const head = `Check on ${x.to}${x.what ? ` (${x.what})` : ""}`;
		if ((heard.get(x.to) ?? -Infinity) >= x.at) continue;  // its reply is in my inbox: not waiting any more
		if (x.live && !on && now - (x.goneSince ?? now) < GONE_GRACE_MS) { waits.push({ ...x, goneSince: x.goneSince ?? now }); continue; }
		if (x.live && !on) {
			if (!x.stopped) { notices.push({ to: x.to, text: `${x.to} left`, at: now }); wakes.push(`${head}: ${x.to} left without replying (${mins} min after your message). Decide: resend, take it over, or tell brook.`); }
			continue;
		}
		const y: Wait = { ...x, live: x.live || on }; delete y.goneSince;
		if (st === "busy") { y.busySeen = true; delete y.idleSince; delete y.stopped; }
		else if (st === "idle" && y.busySeen) {
			y.idleSince ??= now;
			if (now - y.idleSince >= IDLE_GRACE_MS) {
				wakes.push(`${head}: ${x.to} stopped working without replying (${mins} min after your message). Look at its status on the board, then decide.`);
				y.busySeen = false; y.stopped = true; delete y.idleSince;
			}
		}
		waits.push(y);
	}
	return { waits, notices, wakes: wakes.length > 1 ? [`${wakes.length} checks due together:\n${wakes.map(t => `- ${t}`).join("\n")}`] : wakes };
}

/** Open waits, for the shared check clock (brook 11-18: one schedule for all). */
export const openChatWaits = (w: Waiting): number => w.waits.filter(x => !x.stopped).length;

/** The shared clock fired: one line per open wait. */
export function coverChecks(w: Waiting, now = Date.now(), status: Map<string, string> = new Map()): string[] {
	return w.waits.filter(x => !x.stopped).map(x => {
		const st = status.get(x.to);
		return `Check on ${x.to}${x.what ? ` (${x.what})` : ""}: no reply for ${Math.round((now - x.at) / M)} min.${st ? ` It is ${st}.` : ""} Look at what it is doing on the board, then decide: wait, nudge it, or take over.`;
	});
}

/** The footer label: the first sentence of the message, ≤40 chars, with boilerplate removed ("[chat …]", "brook's request (…):", "Please"). @public */
export function gist(message: string, label?: string): string {
	const cut = (t: string) => t.length > 40 ? t.slice(0, 39).trimEnd() + "…" : t;
	if (label?.trim()) return cut(label.trim().replace(/\s+/g, " "));
	const boiler = /^(?:(?:brook'?s?|second|third|new|another|follow-?up|context|fyi|feedback|request)\b[^:]{0,80}?:|this task is now yours\.?)\s*/i;
	for (let line of message.split("\n")) {
		line = line.replace(/\[[^\]]*\]/g, " ").replace(/\([^()]*\b(?:thread|commit|[0-9a-f]{7,})\b[^()]*\)/gi, " ").replace(/\s+/g, " ").trim();
		for (let i = 0; i < 3 && boiler.test(line); i++) line = line.replace(boiler, "");
		line = line.replace(/^(?:feedback|request|note)\b[^.]{0,80}\.\s+/i, "").replace(/^(?:\d+[.)]|[-•*])\s+/, "").replace(/^(please|pls|can you|could you)\s+/i, "");
		const sentence = line.split(/(?<=[.!?。！？])\s/)[0].replace(/[.:;,。]+$/, "").trim();
		if (sentence) return cut(sentence);
	}
	return "";
}

/** The waits in one short form for the status row: "pix (spinner fix), 4u (review)"; the one check time is the clock's. */
export function waitingLines(all: Waiting, _now = Date.now()): string | undefined {
	const waits = all.waits.filter(x => !x.stopped);
	const names = [...new Set(waits.map(x => x.to))].map(n => {
		const labels = waits.filter(x => x.to === n).sort((a, b) => b.at - a.at).map(x => x.what).filter(Boolean) as string[];
		if (!labels.length) return n;
		const shown: string[] = []; for (const l of labels) { if (shown.length && [...shown, l].join(", ").length > 40) break; shown.push(l); }
		const more = labels.length - shown.length;
		return `${n} (${shown.join(", ")}${more ? ` +${more}` : ""})`;
	});
	if (!names.length) return undefined;
	return names.join(", ");
}

/** "pix stopped without replying", for waits whose receiver ended its turn without replying. */
export function stoppedText(w: Waiting): string | undefined {
	const names = [...new Set(w.waits.filter(x => x.stopped).map(x => x.to))];
	return names.length ? `${names.join(", ")} stopped without replying` : undefined;
}

/** The phone's quiet text ("Waiting for pix"), or undefined. */
export function waitingText(w: Waiting): string | undefined {
	const names = [...new Set(w.waits.filter(x => !x.stopped).map(x => x.to))];
	const parts = [names.length ? `Waiting for ${names.join(", ")}` : "", stoppedText(w) ?? "", ...new Set(w.notices.map(x => x.text))].filter(Boolean);
	return parts.length ? parts.join(", ") : undefined;
}

export const sameWaiting = (a: Waiting, b: Waiting) => JSON.stringify(a) === JSON.stringify(b);
