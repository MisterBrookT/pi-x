/**
 * Who this session waits on: asks and handoffs it sent that have no reply yet.
 * Shown as one quiet footer status ("Waiting for pix"); it does not mean anything is running.
 * Kept in ~/.pi/agent/chat/<me>/waiting.json so it survives /reload.
 */
import { knob } from "../core/knobs.ts";
import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export const NOTICE_MS = 10 * 60_000;      // how long "X left" / "No reply from X" stays

import { advance, WAIT_CHECKS, CHECK_DEFAULT_MIN, CHECK_MAX_MS, checkDelay, clock, makeCheck, NO_CHECK, pickNext, type Check } from "../core/check-schedule.ts";
export { CHECK_DEFAULT_MIN, CHECK_MAX_MS, checkDelay, NO_CHECK, type Check };
export type Wait = { thread: string; to: string; kind: string; at: number; live: boolean; what?: string; check?: Check;
	/** The receiver was seen busy after the send, and since when it is idle again (no reply yet). */
	busySeen?: boolean; idleSince?: number;
	/** First tick the live receiver was missing from the board. A Pix reload takes every session off the board for a
	 * few seconds; only an absence longer than GONE_GRACE_MS means it left (11-05: a reload wiped every wait). */
	goneSince?: number;
	/** Held by the sender ("wait until final"): replies on the thread do not end it; only chat close or the timeout. */
	hold?: boolean;
	/** The receiver ended its turn without replying (brook 11-09 "can we solve this inconsistency?"): no longer
	 * "Waiting on X" but the notice "X stopped without replying". A reply or the receiver exiting closes it; busy again resumes it. */
	stopped?: boolean;
	/** The receiver sent me something since the ask (a progress reply or a held wait): it never "stopped without replying". */
	heardAt?: number };
const pickLine = (thread: string) => ` The default checks (${WAIT_CHECKS.join(", ")} min) are used up: pick the next one with chat action=check thread=${thread} checkMinutes=N, or check=off to stop checking.`;
/** The agent's pick after the default steps: the next check in `minutes` (fixed from then on), or "off" (keeps waiting, no checks). */
export function setCheck(w: Waiting, thread: string, pick: number | "off", now = Date.now()): { w: Waiting; found: boolean } {
	const x = w.waits.find(y => y.thread === thread);
	if (!x) return { w, found: false };
	const waits = w.waits.map(y => {
		if (y.thread !== thread) return y;
		if (pick === "off") { const { check: _, ...rest } = y; return rest; }
		return { ...y, check: pickNext(y.check ?? { mode: "fixed", every: 0, n: 0, next: 0 }, pick, now) };
	});
	return { w: { ...w, waits }, found: true };
}
export const IDLE_GRACE_MS = 60_000;
export const GONE_GRACE_MS = 3 * 60_000;
/** When one check fires, checks due within this window fire with it, as one wake. */
export const BATCH_MS = 2 * 60_000;       // idle this long after working, with no reply -> wake now
/** Batch pending waits together; default checks are 15 min then 30 min, then the model picks. */
export const SHARED_TICK_MIN = CHECK_DEFAULT_MIN;
/** The default schedule: handoffs exponential from 15 min, everything else off. */
export function checkFor(kind: string, mode?: string, minutes?: number, at = Date.now()): Check | undefined {
	const m = mode ?? (kind === "handoff" ? "exponential" : "off");
	return (kind === "ask" || kind === "handoff") ? makeCheck(m, minutes, at) : undefined;
}
export type Notice = { thread: string; text: string; at: number };
export type Waiting = { waits: Wait[]; notices: Notice[] };

export const waitingPath = (root: string, me: string) => join(root, me, "waiting.json");

export function loadWaiting(path: string): Waiting {
	try { const w = JSON.parse(readFileSync(path, "utf8")); return { waits: w.waits ?? [], notices: w.notices ?? [] }; } catch { return { waits: [], notices: [] }; }
}

export function saveWaiting(path: string, w: Waiting): void {
	mkdirSync(dirname(path), { recursive: true });
	const tmp = `${path}.${process.pid}.tmp`;
	writeFileSync(tmp, JSON.stringify(w));
	renameSync(tmp, path);
}

/** A sent ask or handoff starts a wait (notes and replies expect nothing back). */
export function sentNote(w: Waiting, n: { thread: string; to: string; kind: string; at?: number; message?: string; label?: string; check?: Check }, live: boolean): Waiting {
	if (n.kind !== "ask" && n.kind !== "handoff") return w;
	// A shared schedule: a new check joins the earliest pending check of this session if that comes no later than its own.
	const shared = Math.min(...w.waits.filter(x => x.check && !x.check.ask && x.thread !== n.thread).map(x => x.check!.next));
	// One shared tick (brook 11-04): a default wait joins the pending shared time, whichever is first; a custom interval only if earlier.
	if (n.check && shared > (n.at ?? Date.now()) && shared < NO_CHECK && (shared <= n.check.next || (n.check.mode === "fixed" && n.check.every === SHARED_TICK_MIN * 60_000))) n = { ...n, check: { ...n.check, next: shared } };
	return { waits: [...w.waits.filter(x => x.thread !== n.thread), { thread: n.thread, to: n.to, kind: n.kind, at: n.at ?? Date.now(), live, ...((n.message || n.label) ? { what: gist(n.message ?? "", n.label) } : {}), ...(n.check ? { check: n.check } : {}) }], notices: w.notices.filter(x => x.thread !== n.thread) };
}

/** brook 11-09 20:05 (false "X stopped without replying"): ANY message from the receiver to me after the ask ends the wait:
 * the same thread, a new thread (the 3-reply cap forces one), or an FYI. Held waits stay open until closed by hand. */
export function receivedNote(w: Waiting, n: { thread: string; from?: string; kind?: string; at?: number }, now = n.at ?? Date.now()): Waiting {
	const settled = (x: Wait) => x.thread === n.thread || (!!n.from && x.to === n.from && now >= x.at);
	const gone = new Set(w.waits.filter(x => settled(x) && !x.hold).map(x => x.thread));
	const waits = w.waits.filter(x => !gone.has(x.thread)).map(x => settled(x) ? { ...x, heardAt: now, stopped: undefined } : x);
	return { waits, notices: w.notices.filter(x => !gone.has(x.thread) && x.thread !== n.thread) };
}

/** Messages already in my inbox but not yet read (the race: a reply written just before its turn ended): sender -> newest time. */
export function inboxHeard(root: string, me: string): Map<string, number> {
	const out = new Map<string, number>(), dir = join(root, me, "inbox");
	try { for (const f of readdirSync(dir)) { if (!f.endsWith(".json")) continue; try { const n = JSON.parse(readFileSync(join(dir, f), "utf8")); if (n?.from && n.at >= (out.get(n.from) ?? -Infinity)) out.set(n.from, n.at); } catch {} } } catch {}
	return out;
}

/** Close waits by hand: one thread, or every wait on a session (name), or "all". */
export function closeWaits(w: Waiting, which: string): { w: Waiting; closed: Wait[] } {
	const hit = (x: Wait) => which === "all" || x.thread === which || x.to === which;
	return { w: { waits: w.waits.filter(x => !hit(x)), notices: w.notices.filter(x => !w.waits.some(y => hit(y) && y.thread === x.thread)) }, closed: w.waits.filter(hit) };
}

/**
 * Periodic check: a peer that was running and is gone -> "X left"; too long -> "No reply from X".
 * A peer that was not running at send time is not "left"; its message waits for it (until the timeout).
 * Waits with a check schedule also return wake-ups for the sender: a due check, the receiver gone, or the
 * receiver back to idle after working without replying. `peers` maps live session name -> status (busy/idle).
 */
export function tick(w: Waiting, live: Set<string> | Map<string, string>, now = Date.now(), heard: Map<string, number> = new Map()): Waiting & { wakes: string[] } {
	const status = live instanceof Map ? live : new Map([...live].map(n => [n, ""]));
	const waits: Wait[] = [], notices = w.notices.filter(x => now - x.at < NOTICE_MS), wakes: string[] = [];
	const early: [Wait, Wait, number, boolean, string | undefined][] = [];
	for (const x of w.waits) {
		const on = status.has(x.to), st = status.get(x.to), mins = Math.round((now - x.at) / 60_000);
		const head = `Check on ${x.what || x.kind} (thread ${x.thread}, to ${x.to})`;
		if (x.live && !on && now - (x.goneSince ?? now) < GONE_GRACE_MS) { waits.push({ ...x, goneSince: x.goneSince ?? now }); continue; }
		if (x.live && !on && x.stopped) continue;  // it stopped without replying, then exited: the wait closes
		if (x.live && !on) {
			notices.push({ thread: x.thread, text: `${x.to} left`, at: now });
			if (x.check) wakes.push(`${head}: ${x.to} left without replying (${mins} min after the ${x.kind}). Decide: resend, take it over, or tell brook.`);
			continue;
		}
		// No time limit (brook 11-09 removed wait.noReplyMin and giveUpMin): a wait ends on a reply, chat close, or the receiver leaving.
		const y: Wait = { ...x, live: x.live || on }; delete y.goneSince;
		if (st === "busy") { y.busySeen = true; delete y.idleSince; delete y.stopped; }
		else if (st === "idle" && y.busySeen) {
			y.idleSince ??= now;
			// Re-checked when it fires: a message from it since the ask (even one still in my inbox) means it replied.
			const replied = y.heardAt !== undefined || (heard.get(x.to) ?? -Infinity) >= x.at;
			if (replied) { y.busySeen = false; delete y.idleSince; }
			else if (now - y.idleSince >= IDLE_GRACE_MS) {
				if (x.check) wakes.push(`${head}: ${x.to} stopped working without replying (${mins} min after the ${x.kind}). Look at its status and last output on the board, then decide.`);
				y.busySeen = false; y.stopped = true; delete y.idleSince;
			}
		}
		if (x.check) {
			if (now < x.check.next && x.check.next - now <= BATCH_MS) early.push([y, x, mins, on, st]);
			else if (now >= x.check.next) {
				const state = !on ? "not running" : st || "running";
				y.check = advance(x.check, now);
				wakes.push(`${head}: no reply for ${mins} min. It is ${state}. Look at its status and what it is doing on the board, then decide: wait, nudge it, or take over.${y.check.ask ? pickLine(x.thread) : ""}`);
			}
		}
		waits.push(y);
	}
	// Checks almost due ride along with one that fires now, so the sender wakes once, not minutes apart.
	if (wakes.length) for (const [y, x, mins, on, st] of early) {
		y.check = advance(x.check!, now);
		wakes.push(`Check on ${x.what || x.kind} (thread ${x.thread}, to ${x.to}): no reply for ${mins} min. It is ${!on ? "not running" : st || "running"}. Look at its status and what it is doing on the board, then decide: wait, nudge it, or take over.${y.check.ask ? pickLine(x.thread) : ""}`);
	}
	// After checks fire, every pending check moves to one common next time: the shortest of their next intervals.
	const before = new Map(w.waits.map(x => [x.thread, x.check?.n]));
	const fired = waits.filter(y => y.check && y.check.n !== before.get(y.thread));
	if (fired.length) {
		// A wait whose default steps ran out waits for the agent's pick; it does not join or set the shared time.
		const next = Math.min(...fired.filter(y => !y.check!.ask).map(y => y.check!.next));
		if (next < NO_CHECK) for (const y of waits) if (y.check && !y.check.ask) y.check = { ...y.check, next };
	}
	return { waits, notices, wakes: wakes.length > 1 ? [`${wakes.length} checks due together:\n${wakes.map(t => `- ${t}`).join("\n")}`] : wakes };
}

/**
 * A short task summary (≤40 chars): the sender's label if given, else the first real sentence with
 * boilerplate removed ("[chat handoff …]", "brook's request (…):", "Feedback from brook on …:", thread ids, "Please").
 */
export function gist(message: string, label?: string): string {
	const cut = (t: string) => t.length > 40 ? t.slice(0, 39).trimEnd() + "…" : t;
	if (label?.trim()) return cut(label.trim().replace(/\s+/g, " "));
	const boiler = /^(?:(?:brook'?s?|second|third|new|another|follow-?up|context|fyi|feedback|request)\b[^:]{0,80}?:|this task is now yours\.?)\s*/i;
	for (let line of message.split("\n")) {
		line = line.replace(/\[[^\]]*\]/g, " ").replace(/\([^()]*\b(?:thread|commit|[0-9a-f]{7,})\b[^()]*\)/gi, " ").replace(/\s+/g, " ").trim();
		for (let i = 0; i < 3 && boiler.test(line); i++) line = line.replace(boiler, "");
		// "Feedback from brook on the artifacts. He clicked …": the lead-in sentence about brook is boilerplate too.
		line = line.replace(/^(?:feedback|request|note)\b[^.]{0,80}\.\s+/i, "").replace(/^(?:\d+[.)]|[-•*])\s+/, "").replace(/^(please|pls|can you|could you)\s+/i, "");
		const sentence = line.split(/(?<=[.!?。！？])\s/)[0].replace(/[.:;,。]+$/, "").trim();
		if (sentence) return cut(sentence);
	}
	return "";
}

const ago = (ms: number) => ms < 60_000 ? "now" : ms < 3_600_000 ? `${Math.floor(ms / 60_000)}m` : `${Math.floor(ms / 3_600_000)}h${Math.floor(ms % 3_600_000 / 60_000) ? Math.floor(ms % 3_600_000 / 60_000) + "m" : ""}`;
/** The waits in one short form, shared by the idle and the Working row (brook 11-04): distinct sessions, then the one
 * shared check time: "pix, pix-bell, news-infra, next check 14:30". The footer adds "Waiting on". */
export function waitingLines(all: Waiting, _now = Date.now()): string | undefined {
	const w = { ...all, waits: all.waits.filter(x => !x.stopped) };
	// brook 11-09: say what for; "(3)" confused him. Labels, newest first, cut to fit: "pix (spinner fix, one screen state +1)".
	const names = [...new Set(w.waits.map(x => x.to))].map(n => {
		const labels = w.waits.filter(x => x.to === n).sort((a, b) => b.at - a.at).map(x => x.what).filter(Boolean) as string[];
		if (!labels.length) return n;
		const shown: string[] = []; for (const l of labels) { if (shown.length && [...shown, l].join(", ").length > 40) break; shown.push(l); }
		const more = labels.length - shown.length;
		return `${n} (${shown.join(", ")}${more ? ` +${more}` : ""})`;
	});
	if (!names.length) return undefined;
	const next = Math.min(...w.waits.filter(x => x.check && !x.check.ask).map(x => x.check!.next));
	return `${names.join(", ")}${next < NO_CHECK ? `, next check ${clock(next)}` : ""}`;
}

/** One notice for waits whose receiver ended its turn without replying: "pix stopped without replying". */
export function stoppedText(w: Waiting): string | undefined {
	const names = [...new Set(w.waits.filter(x => x.stopped && !w.waits.some(y => y.to === x.to && !y.stopped)).map(x => x.to))];
	return names.length ? `${names.join(", ")} stopped without replying` : undefined;
}

/** The short status beside remote/memory: only notices ("pix left", "No reply from pix"); waits have their own line. */
export function noticeText(w: Waiting): string | undefined {
	// "No reply from X" is redundant while the waits line still lists X.
	const parts = [...new Set(w.notices.filter(x => !w.waits.some(y => x.text.endsWith(` ${y.to}`) && x.text.startsWith("No reply"))).map(x => x.text))];
	return parts.length ? parts.join(", ") : undefined;
}

/** The footer text, or undefined when there is nothing to say. */
export function waitingText(w: Waiting): string | undefined {
	const names = [...new Set(w.waits.filter(x => !x.stopped).map(x => x.to))];
	const parts = [names.length ? `Waiting for ${names.join(", ")}` : "", stoppedText(w) ?? "", ...new Set(w.notices.map(x => x.text))].filter(Boolean);
	return parts.length ? parts.join(", ") : undefined;
}

/** Threads this session started (work it handed out), next to waiting.json so they survive /reload. Newest 200. */
const startedPath = (waitingFile: string) => join(dirname(waitingFile), "started.json");
const readStarted = (f: string): string[] => { try { const a = JSON.parse(readFileSync(startedPath(f), "utf8")); return Array.isArray(a) ? a : []; } catch { return []; } };
export function startedThread(waitingFile: string, thread: string): void {
	try { mkdirSync(dirname(waitingFile), { recursive: true }); writeFileSync(startedPath(waitingFile), JSON.stringify([...readStarted(waitingFile).filter(t => t !== thread), thread].slice(-200))); } catch {}
}
export const delegated = (waitingFile: string, thread: string) => readStarted(waitingFile).includes(thread);
/** A progress reply ("(b) starts after (a), results later"): more is coming on this thread, so it does not end the wait. */
export const promisesMore = (text: string) => /\b(?:results?|numbers?|report|update|answer)s?\b[^.\n]{0,40}\b(?:later|soon|when|once|after|to follow|to this thread|next)\b|\b(?:still|now)\s+(?:running|working|going|in progress)\b|\b(?:in progress|will (?:report|send|reply|post|update|follow up)|starts? after|after (?:it|that|this) (?:finishes|is done)|eta\b|pending|not done yet|queued)\b|稍后|跑完|进行中|完成后/i.test(text);
/** A reply that hands out work and expects it back ("Approved, go now. Report sha…", "Start them now"): it waits like a new
 *  message (brook 11-06: 4u approved work on old threads and showed no "Waiting on" row). */
export const asksBack = (text: string) => /\b(?:report(?:s|ing)?\b(?! from)|let me know|tell me (?:when|how|if|what)|send (?:me )?(?:the )?(?:results?|sha|numbers?)|reply (?:when|with)|ping me|get back to me|when (?:it'?s |you'?re )?done|go now|start (?:it|them|now|on it)|go ahead)|回我|告诉我|做完/i.test(text);
/** A short reply that only takes the job ("Taking both.", "On it", "收到"), never one that carries a result. */
export const isAck = (text: string) => text.trim().length <= 160 && !/\b(?:done|fixed|finished|committed|merged|deployed|result|answer is|here(?:'s| is| are))\b|完成|搞定/i.test(text)
	&& /^\W*(?:ok(?:ay)?|sure|got it|ack(?:ed)?|yes)?[\s,.!]*(?:taking (?:it|both|them|this|that|all|these|over)|on it|i'?ll (?:take|do|handle|look)|looking (?:into|at)|working on|will do|starting(?: now| on)?|got it|收到|好的|在做)/i.test(text);
/** A reply on a thread I'm waiting on that only acknowledges or promises more ("taking both", "results later") does not end the
 *  wait: the row stays until the real answer (brook 11-06: "Waiting on news-running" vanished on "taking both"). It is marked live. */
export function receivedProgress(w: Waiting, n: { thread: string; text: string; at?: number }): Waiting | undefined {
	if (!w.waits.some(x => x.thread === n.thread) || !(promisesMore(n.text) || isAck(n.text))) return undefined;
	const at = n.at ?? Date.now();
	return { waits: w.waits.map(x => x.thread === n.thread ? { ...x, live: true, what: x.what ?? "the answer", heardAt: at, stopped: undefined } : x), notices: w.notices.filter(x => x.thread !== n.thread) };
}
/** Held waits stay open on any reply until closed by hand (chat close) or the usual timeout. */
export function holdWait(w: Waiting, thread: string): { w: Waiting; found: boolean } {
	const found = w.waits.some(x => x.thread === thread);
	return { w: { ...w, waits: w.waits.map(x => x.thread === thread ? { ...x, hold: true } : x) }, found };
}
/** A capped reply on work I handed out: keep (or reopen) the wait on its sender, with no checks. It ends on the next message or the usual timeout. */
export function keepDelegatedWait(w: Waiting, n: { thread: string; from: string; at?: number }, what = "results"): Waiting {
	if (w.waits.some(x => x.thread === n.thread)) return w;
	return { ...w, waits: [...w.waits, { thread: n.thread, to: n.from, kind: "ask", at: n.at ?? Date.now(), live: true, what }] };
}

export const sameWaiting = (a: Waiting, b: Waiting) => JSON.stringify(a) === JSON.stringify(b);
