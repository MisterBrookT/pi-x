/**
 * Who this session waits on. brook 11-10: "one conversation per pair of sessions, like a WeChat chat.
 * If the last message is mine, I'm waiting, so checks run."
 *
 * - One wait per peer, keyed by its name. Sending starts it (or restarts its clock); any message from the peer ends it;
 *   `chat close` ends it by hand. Nothing else.
 * - Checks: 30 min, then 60 min, then the agent picks (close, send again, or check checkMinutes=N).
 * - The peer exiting, or ending its turn without replying, wakes the sender right away.
 * Kept in ~/.pi/agent/chat/<me>/waiting.json so it survives /reload.
 */
import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { clock, NO_CHECK, WAIT_CHECKS, nextCheck, type Check } from "../core/tracker.ts";
/** The schedule is the shared tracker's (brook 11-10): one 30 -> 60 -> agent picks, for chat, jobs and subagents. */
export { NO_CHECK, WAIT_CHECKS, nextCheck, type Check };

const M = 60_000;
export const NOTICE_MS = 10 * M;          // how long "X left" stays
export const IDLE_GRACE_MS = M;           // idle this long after working, with no reply -> "stopped without replying"
/** A Pix reload takes every session off the board for seconds; only a longer absence means it left. */
export const GONE_GRACE_MS = 3 * M;

export type Wait = { to: string; at: number; live: boolean; what?: string; check?: Check;
	busySeen?: boolean; idleSince?: number; goneSince?: number;
	/** The receiver ended its turn without replying: "X stopped without replying" instead of "Waiting on X". */
	stopped?: boolean };
export type Notice = { to: string; text: string; at: number };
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

/** I sent to `to`: the last message is mine, so I wait; the clock restarts. */
export function sentNote(w: Waiting, n: { to: string; at?: number; message?: string; label?: string }, live: boolean): Waiting {
	const at = n.at ?? Date.now(), what = gist(n.message ?? "", n.label);
	return { waits: [...w.waits.filter(x => x.to !== n.to), { to: n.to, at, live, ...(what ? { what } : {}), check: nextCheck(0, at) }], notices: w.notices.filter(x => x.to !== n.to) };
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

/** After the default checks: the agent picks the next one in `minutes`. */
export function setCheck(w: Waiting, to: string, minutes: number, now = Date.now()): { w: Waiting; found: boolean } {
	const found = w.waits.some(x => x.to === to);
	return { w: { ...w, waits: w.waits.map(x => x.to === to ? { ...x, check: { n: x.check?.n ?? WAIT_CHECKS.length, next: now + minutes * M } } : x) }, found };
}

/** Messages already in my inbox but not yet read (a reply written just before its turn ended): sender -> newest time. */
export function inboxHeard(root: string, me: string): Map<string, number> {
	const out = new Map<string, number>(), dir = join(root, me, "inbox");
	try { for (const f of readdirSync(dir)) { if (!f.endsWith(".json")) continue; try { const n = JSON.parse(readFileSync(join(dir, f), "utf8")); if (n?.from && n.at >= (out.get(n.from) ?? -Infinity)) out.set(n.from, n.at); } catch {} } } catch {}
	return out;
}

const PICK = (to: string) => ` The default checks (${WAIT_CHECKS.join(", ")} min) are used up: chat close to="${to}" to stop waiting, or chat check to="${to}" checkMinutes=N for one more check.`;

/**
 * Periodic check. `peers` maps live session name -> status (busy/idle). Returns wake-up texts for the sender:
 * a due check, the receiver gone, or the receiver back to idle after working without replying.
 */
export function tick(w: Waiting, live: Set<string> | Map<string, string>, now = Date.now(), heard: Map<string, number> = new Map(), o: { checks?: boolean } = {}): Waiting & { wakes: string[] } {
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
		if (o.checks !== false && y.check && now >= y.check.next) {
			y.check = nextCheck(y.check.n + 1, now);
			wakes.push(`${head}: no reply for ${mins} min. It is ${!on ? "not running" : st || "running"}. Look at what it is doing on the board, then decide: wait, nudge it, or take over.${y.check.next >= NO_CHECK ? PICK(x.to) : ""}`);
		}
		waits.push(y);
	}
	return { waits, notices, wakes: wakes.length > 1 ? [`${wakes.length} checks due together:\n${wakes.map(t => `- ${t}`).join("\n")}`] : wakes };
}

/** The earliest quiet check the chat waits ask for (the shared clock's chat source, brook 11-11). */
export function nextChatCheck(w: Waiting): number | undefined {
	const n = Math.min(NO_CHECK, ...w.waits.filter(x => !x.stopped).map(x => x.check?.next ?? NO_CHECK));
	return n < NO_CHECK ? n : undefined;
}

/** The shared clock fired: one line per open wait; due ones move to their next step (30 -> 60 -> the agent picks). */
export function coverChecks(w: Waiting, now = Date.now(), status: Map<string, string> = new Map()): { w: Waiting; lines: string[] } {
	const lines: string[] = [];
	const waits = w.waits.map(x => {
		if (x.stopped) return x;
		const mins = Math.round((now - x.at) / M), due = !!x.check && now >= x.check.next, st = status.get(x.to);
		const y = due ? { ...x, check: nextCheck(x.check!.n + 1, now) } : x;
		const step = y.check && y.check.next >= NO_CHECK ? PICK(x.to) : due ? "" : y.check ? ` Its own check ${clock(y.check.next)}.` : "";
		lines.push(`Check on ${x.to}${x.what ? ` (${x.what})` : ""}: no reply for ${mins} min.${st ? ` It is ${st}.` : ""} Look at what it is doing on the board, then decide: wait, nudge it, or take over.${step}`);
		return y;
	});
	return { w: { ...w, waits }, lines };
}

/** The footer label: the first sentence of the message, ≤40 chars, with boilerplate removed ("[chat …]", "brook's request (…):", "Please"). */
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

/** The waits in one short form for the status row: "pix (spinner fix), 4u (review), next check 14:30". */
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
	const next = Math.min(...waits.map(x => x.check?.next ?? NO_CHECK));
	return `${names.join(", ")}${next < NO_CHECK ? `, next check ${clock(next)}` : ""}`;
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
