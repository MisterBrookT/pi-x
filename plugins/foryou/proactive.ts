// Proactive loop core: receive -> judge -> notify -> act.
// Pure helpers only. Channels live in proactive-sources.ts; IO in plugins/foryou/daemon.ts,
// the one list in proactive-store.ts (shared by the Mac 4u list and Phi Remote "4u").
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ForyouSettings } from "./defaults.ts";
import { userPhi } from "../shared/phi-home.ts";

const PROACTIVE_DIR = process.env.PHI_PROACTIVE_DIR || join(userPhi(), "proactive");
export const paths = (dir = PROACTIVE_DIR) => ({
	dir,
	log: join(dir, "daemon.log"),
	memoryLog: join(dir, "memory.log"),
});

/** One watched channel. `kind` picks the adapter in proactive-sources.ts; extra keys are adapter-specific. */
export interface Source { kind: string; id: string; name: string; project?: string; chat?: "group" | "private"; [key: string]: unknown }
/** 4u's settings: config.json `foryou` plus the round model (models.4u-round); read by settings.ts, the Phi app's config (brook 12-06, was ~/.phi/proactive/config.json). */
export type Config = ForyouSettings & { sources: Source[]; model: string };

export interface Msg { id: string; time: string; sender: string; text: string }
/**
 * One open loop: something unfinished between brook and someone else. `button` names the prepared
 * next step ("Draft reply"); `due` is a date when something is owed.
 */
interface Alert { title: string; why: string; action: string; refs: string[]; button?: string; due?: string; project?: string;
	/** A live Pi session the judge thinks should do the next step (offered on the card). */
	to?: string;
	/** The card's main buttons, written by the judge for this loop. */
	choices?: Choice[];
	/** The line of work this loop belongs to. */
	line?: string;
	/** The person who needs brook (their avatar on the card); source = the app they wrote in, id = their id there if known. */
	who?: { name: string; source?: string; id?: string } }
/**
 * One button on a card. `run` says where the work goes: "here" = the 4u session does it,
 * "discuss" = 4u talks it through first, a live session id, "new" (a session in the project),
 * "no" = close the loop.
 * `prompt` is what that session is told to do (default: the loop's next step).
 */
interface Choice { label: string; run: string; prompt?: string }
/** One Pi session open right now, as the judge sees it: what brook is working on. */
export interface WorkSession { id: string; name: string; cwd: string; busy?: boolean; todo?: string; preview?: string }
/**
 * Status: pending = needs brook; onit = a Pi session took it; done/dismissed/resolved = closed. Nothing is ever parked
 * or hidden (brook 11-09: "do it or delete it. They should all seen by me"). `quiet` = kept but not pushed.
 * @public */
export type Status = "pending" | "onit" | "done" | "dismissed" | "resolved";
export interface Item extends Alert { autonomy?: "do" | "prepare" | "discuss"; autonomyWhy?: string; id: string; at: string; source: string; sourceKey: string; howToRead: string; status: Status; quiet?: boolean; session?: string; at_status?: string;
	/** Folder of the session working on it, so a closed session can be resumed there. */
	sessionCwd?: string;
	/** The loop's brief: dated progress lines written by whoever worked on it. Survives any chat. */
	note?: string;
	/** What 4u already prepared under the hood (a draft, the facts found), shown on the card. */
	prepared?: string;
	/** When `prepared` was last written (a draft ready later than the loop), so it sorts as the newest comment. */
	preparedAt?: string;
	/** The button brook tapped on a ready draft: his approval to do exactly that with exactly that text. */
	approved?: string;
	/** A job card offered in a session: brook answers there (Do it / Discuss / No / Something else). */
	suggest?: { session: string; name?: string; at: string; answer?: "do" | "discuss" | "no" | "notnow" | "else"; text?: string; answeredAt?: string; by?: string } }

/** The daemon script: work sessions call its `note` verb to leave progress on a loop. */
const daemonScript = fileURLToPath(new URL("./daemon.ts", import.meta.url));

export const isOpen = (i: Pick<Item, "status">) => i.status === "pending" || i.status === "onit";
/** Shown as "needs you": every pending loop. `now` is kept for callers; nothing is time-hidden any more. */
export const needsYou = (i: Pick<Item, "status">, _now = Date.now()) => i.status === "pending";

export const sourceKey = (s: Source) => `${s.kind}:${s.id}`;

/** Messages after the last seen id. If the cursor is gone, treat everything as new. */
/** How far back the daemon pages to reach a chat's cursor; beyond it, 4u gets a gap warning. */
export const PAGE_CAP = 300;
export interface Gap { count: number; more: boolean; from: string; to: string }
/**
 * The newest window may start after the cursor (more than 30 new messages piled up, e.g. while the model was out of
 * quota): page back in growing windows (100, then the cap) until the cursor is in view. If it never is, the window
 * is kept and the gap is reported: `count` messages were seen after the cursor time; older ones (`more`) were not.
 */
export async function pageBack(msgs: Msg[], lastId: string | undefined, lastTime: string | undefined, fetchN: ((n: number) => Promise<Msg[]>) | undefined, cap = PAGE_CAP): Promise<{ msgs: Msg[]; gap?: Gap }> {
	const reached = (l: Msg[]) => !lastId || l.some(m => m.id === lastId) || !lastTime || !l.length || l[0].time <= lastTime;
	if (!fetchN || reached(msgs)) return { msgs };
	let got = msgs;
	for (const n of [100, cap].filter(n => n > msgs.length && n <= cap)) { got = await fetchN(n); if (reached(got)) return { msgs: got }; if (got.length < n) return { msgs: got }; }
	return { msgs: got, gap: { count: got.length, more: true, from: lastTime!, to: got[0]?.time ?? "" } };
}
/** The one line 4u gets when a backlog was deeper than the cap. */

export function newSince(msgs: Msg[], lastId?: string, lastTime?: string): Msg[] {
	if (!lastId) return msgs;
	const i = msgs.findIndex(m => m.id === lastId);
	// The cursor message can drop out of view (an old thread reply); then only take messages after its time.
	if (i < 0) return lastTime ? msgs.filter(m => m.time > lastTime) : msgs;
	return msgs.slice(i + 1);
}

/**
 * Cursor for a chat seen for the first time. The very first daemon run marks everything seen (no flood).
 * Later, a new chat (e.g. a private chat that just entered the recent list) is not history: messages after
 * the previous check, within the last day, are judged. Message times are local "YYYY-MM-DD HH:MM" (tzHours).
 */
export function firstSeen(msgs: Msg[], lastCheck: string | undefined, tzHours: number, now = Date.now()): { cursor: { id: string; time: string } } {
	const end = msgs.at(-1), all = { cursor: { id: end?.id ?? "0", time: end?.time ?? "" } };
	if (!lastCheck || !end) return all;
	const local = (ms: number) => new Date(ms + tzHours * 3_600_000).toISOString().slice(0, 16).replace("T", " ");
	const from = local(Math.max(Date.parse(lastCheck), now - 86_400_000));
	const fresh = msgs.findIndex(m => m.time >= from);
	if (fresh < 0) return all;
	const before = msgs[fresh - 1];
	return { cursor: before ? { id: before.id, time: before.time } : { id: "0", time: "0000" } };
}

/**
 * What to judge for one source. New messages include the user's own replies: they are what
 * resolves an alert. Judge when someone else wrote, or when the user wrote and this source
 * still has pending alerts (so his reply can close them). His own chatter alone costs nothing.
 */
/** The user's other sender names (config `foryou.meAliases`); the daemon sets them from the config at start. */
export const defaultMeAliases: string[] = [];
export function setMeAliases(list: readonly string[] = []): void { defaultMeAliases.splice(0, defaultMeAliases.length, ...list); }
/**
 * Is this sender the user? They show up under several names (a chat nickname, a group nickname with their school, the
 * source's own "me"). Matching only one exact name made their replies look like someone else's, so answered loops stayed open.
 */
export function isMe(sender: string, me: string, aliases: string[] = defaultMeAliases): boolean {
	const s = sender.trim(); if (!s) return false;
	const names = [me, ...aliases].map(n => n.trim()).filter(Boolean);
	return s === "me" || s.endsWith("(me)") || names.some(n => s === n || s.split(/\s+/).includes(n) || n.split(/\s+/).every(w => s.split(/\s+/).includes(w)));
}

const PERMISSION = "Mac permission required";
/** DingTalk data blocked while the Mac is unlocked: the app's Full Disk Access grant is gone. */
export const FDA = "Phi lost Full Disk Access";
export interface Problem { source: string; since: string; times: number; error: string }
/** Plain words for a fetch error: a login that expired reads differently from a flaky network. */
export function problemText(error: string): string {
	if (/lost Full Disk Access/.test(error)) return FDA;
	if (/Full Disk Access|App Data|SystemPolicyAppData|\bEPERM\b|\bEACCES\b|operation not permitted/i.test(error)) return PERMISSION;
	if (/token_invalid|authentication|auth.*expired|not logged in|login/i.test(error)) return "login expired";
	if (/timed? ?out|ETIMEDOUT|ECONNRESET|ENOTFOUND|network/i.test(error)) return "network";
	if (/usage limit|rate.?limit|quota|extra usage|\b429\b/i.test(error)) return "model out of quota";
	if (/pi exited/i.test(error)) return "model call failed";
	return error.split("\n").find(l => /message|error/i.test(l))?.replace(/[\s"{},]+/g, " ").trim().slice(0, 80) || error.split("\n")[0].slice(0, 80);
}
/**
 * Track failing sources across ticks. A source counts as a problem after it failed `after` checks in a row;
 * one success clears it. Returns the new state (keyed by source name).
 */
export function trackHealth(old: Record<string, Problem>, failed: { source: string; error: string }[], ok: string[], now: string, current?: string[]): Record<string, Problem> {
	const next: Record<string, Problem> = {};
	// A WeChat/DingTalk chat that dropped out of the recent-chats list is never read again, so its old error never
	// cleared (10-15..10-20 "get_message talker : … limit :", a since-fixed argument format, still shown 10-28).
	const gone = (k: string) => !!current && /^(WeChat|DingTalk): /.test(k) && !current.includes(k);
	for (const [k, p] of Object.entries(old)) if (!ok.includes(k) && !gone(k)) next[k] = p;
	for (const f of failed) next[f.source] = { source: f.source, since: old[f.source]?.since ?? now, times: (old[f.source]?.times ?? 0) + 1, error: problemText(f.error) };
	return next;
}
/**
 * What brook sees: problems that lasted 3+ checks, grouped by kind ("Feishu: login expired, 12 chats").
 * A missing Mac permission will not fix itself, so it shows on the first failure.
 */
export function healthSummary(state: Record<string, Problem>, after = 3): { text: string; since: string }[] {
	const groups = new Map<string, Problem[]>();
	const fda = Object.values(state).filter(p => p.error === FDA);
	const out: { text: string; since: string }[] = [];
	// One line, whatever the number of chats: the fix is one switch in System Settings.
	if (fda.length) out.push({ text: `${FDA}: DingTalk paused`, since: fda.map(p => p.since).sort()[0] });
	for (const p of Object.values(state)) if (p.error !== FDA && p.times >= (p.error === PERMISSION ? 1 : after)) { const kind = p.source.startsWith("WeChat") ? "WeChat" : p.source.startsWith("DingTalk") ? "DingTalk" : p.source === "Gmail" ? "Gmail" : /model|pile|tidy/.test(p.source) ? "4u" : "Feishu"; const k = `${kind}: ${p.error}`; groups.set(k, [...(groups.get(k) ?? []), p]); }
	return [...out, ...[...groups].map(([k, ps]) => ({ text: `${k} (${ps.length === 1 ? ps[0].source.replace(/^(WeChat|DingTalk): /, "") : `${ps.length} chats`})`, since: ps.map(p => p.since).sort()[0] }))];
}

/**
 * Silence watch: a source kind (WeChat, Feishu, meetings, Gmail…) whose last good read is older than `hours`
 * is a problem, even if each failure alone looked sporadic. `seen` maps kind -> last success ISO time.
 */
export function silentSources(seen: Record<string, string>, kinds: string[], now = Date.now(), hours = 6): { text: string; since: string }[] {
	return kinds.filter(k => seen[k] && now - Date.parse(seen[k]) > hours * 3_600_000)
		.map(k => ({ text: `${k}: no good read for ${Math.round((now - Date.parse(seen[k])) / 3_600_000)} h`, since: seen[k] }));
}
export const sourceKind = (name: string) => /^WeChat/.test(name) ? "WeChat" : /^DingTalk/.test(name) ? "DingTalk" : /meeting/i.test(name) ? "Feishu meetings" : /^Gmail/.test(name) ? "Gmail" : /^model$/.test(name) ? "" : "Feishu";

/** Public view of one item for the phone: no internal paths or commands. */
export const publicItem = (i: Item) => ({ autonomy: i.autonomy ?? "", prepared: i.prepared ?? "", line: i.line ?? "", session: i.session ?? "", quiet: !!i.quiet, id: i.id, ...(i.who ? { who: i.who } : {}), title: i.title, why: i.why, action: i.action, source: i.source, kind: String(i.sourceKey ?? "").split(":")[0], project: i.project ?? "", at: i.at, status: i.status, handledAt: i.at_status ?? "", button: i.button ?? "", due: i.due ?? "", note: i.note ?? "", suggest: i.suggest && !i.suggest.answer ? { session: i.suggest.session, name: i.suggest.name ?? "" } : undefined });

/** The task a session gets for a loop: the loop, its brief so far, and how to leave progress behind. */
export function actPrompt(it: Item, dir = PROACTIVE_DIR): string {
	const cli = `${dir === join(userPhi(), "proactive") ? "" : `PHI_PROACTIVE_DIR=${dir} `}node ${daemonScript}`;
	return `${it.session && it.status === "onit" ? `(Picked up again; earlier work is in Pi session ${it.session}.)\n\n` : ""}A proactive loop from ${it.source}${it.project ? ` (project: ${it.project})` : ""}:

**${it.title}**
Why: ${it.why}
Suggested next step: ${it.action}${it.due ? `\nDue: ${it.due}` : ""}
Original items: ${it.howToRead}
${it.note ? `\nProgress so far (the loop's brief):\n${it.note}\n` : ""}
${it.approved && it.prepared ? `brook tapped "${it.approved}" on this exact draft. That is his confirmation: do it now with exactly this text (no edits, nothing else outbound):\n${it.prepared}\n` : `Read the referenced items and any project files you need, then do this next step.
Sending follows brook's message rules: a routine reply or update in a conversation and task that already exist may go out directly (exact signature line, exact recipient, read it back, no blind retry). Ask him first only for money, credentials, a new recipient, sensitive personal claims, new commitments, or anything destructive or exposing, or when he asked for a draft first.`}
When you stop, record where the loop stands, so whoever picks it up next knows (one of these):
After each step, decide brook's next move yourself (a short, specific button, not "Do it") and hand it back with next, so his post always offers the one thing that makes sense now.
- still in progress: ${cli} note ${it.id} "<what is done, what is next>"
- this step is finished and the next step is brook's (e.g. after a test, sending the results):
  ${cli} next ${it.id} "<1-3 word outcome button, e.g. Send results to Parker>" "<the next step>" "<what is done>"
  If you prepared something for brook to approve (a reply draft, a message), add it as a 4th argument: the exact text he would send. It becomes the newest comment on his post and the main button sends it.
- the whole loop is finished (nothing left to do): ${cli} finished ${it.id} "<what was done, one line>"
  (brook gets it back once to check and close; never leave a finished loop "on it")`;
}

/** brook 12-19: the hub lists sessions in creation order (phi#119, a fixed sidebar), so 4u takes the 12 most recently
 * active (updatedAt, newest first), not the 12 oldest. @public (tests) */
export function recentSessions(list: Record<string, unknown>[]): WorkSession[] {
	const at = (s: Record<string, unknown>) => Number(s?.updatedAt) || 0;
	return [...list].sort((a, b) => at(b) - at(a)).slice(0, 12).map(s => ({ id: String(s.id), name: String(s.name ?? ""), cwd: String(s.cwd ?? ""), busy: !!s.busy, todo: s.todo ? String(s.todo).slice(0, 160) : undefined, preview: s.preview ? String(s.preview).slice(0, 160) : undefined }));
}
