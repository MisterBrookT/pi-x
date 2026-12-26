// brook 12-10 (approved plan): a watchdog or health alert goes to the agent that owns it, not to brook's 4u list.
// One fixed rule per alert, set by the sender (watch.toml `notify = "<session>"`, health/owners.ts): the same alert
// always reaches the same session. A session that is not running gets the alert in its chat inbox and is started, so
// nothing waits on someone opening it. The owning session handles it.
// CLI: scripts/alert.mjs. State: phi.db kv `alert-sent` (key -> last text sent) and `alert-started` (session -> ms).
import { kvGet, kvSet, writable } from "../shared/phidb.ts";
import { locked } from "../shared/index-db.ts";
import { launchPi } from "../shared/launch.ts";
import { chatRoot, dirOf, find, isLive, send } from "./chat.ts";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { tmuxServer } from "../shared/tmux-server.ts";
import { requireNoLivePi } from "./live-session-id.ts";

/** `daily`: at most one per key in 24 h, whatever the text (brook 2026-12-24: the free GB in the disk alert made each run a new one).
 *  `run`: the source result the alert is about (a nightly run): the same text from the same run is sent once, never reminded. */
export interface AlertReq { to: string; from: string; key: string; text: string; fixed?: boolean; run?: string; daily?: boolean }
export type AlertReply = { status: "sent" | "unchanged" | "fixed" | "not_open"; to: string; started?: boolean };
export class AlertError extends Error {}
type Peer = { name: string; cwd: string; session?: string };
export interface AlertDeps { root?: string; launch?: (cwd: string, session?: string) => Promise<void>; now?: number }

/** A session is started at most once per this long, so a burst of alerts opens one session, not many. */
export const START_COOLDOWN_MS = 10 * 60_000;
const SENT = "alert-sent", SENT_META = "alert-sender", STARTED = "alert-started", SENT_AT = "alert-sent-at", SENT_RUN = "alert-sent-run";
export const REMIND_MS = 4 * 3_600_000; // an unchanged alert is sent again at most this often
const DAY_MS = 24 * 3_600_000;
const peerOf = (name: string, root: string): Peer | undefined => { try { return JSON.parse(readFileSync(join(dirOf(root, name), "me.json"), "utf8")); } catch { return undefined; } };

/**
 * Deliver one alert. `key` is the alert's identity (check + subject): while its text is the same it is sent once;
 * `fixed` sends one "fixed" note, only for a key that was sent. The owner must be a known session name (live or asleep).
 */
export async function deliverAlert(r: AlertReq, deps: AlertDeps = {}): Promise<AlertReply> {
	const root = deps.root ?? chatRoot(), now = deps.now ?? Date.now();
	const { to, from, key, text } = checked(r, root);
	const id = `${to}\n${key}`;
	if (r.fixed) return fixedNote(id, to, from, key, text, root);
	if (r.daily) {
		const last = kvGet<Record<string, number>>(SENT_AT, {})[id] ?? 0; // kept when the alert clears, so one that comes and goes stays quiet
		if (now - last < DAY_MS || !claimOnce(`alert-claim:${id}\ndaily ${last}\n${Math.floor(now / DAY_MS)}`, now)) return { status: "unchanged", to };
	} else if (!claimOnce(`alert-claim:${id}\n${r.text}\n${r.run ?? Math.floor(now / REMIND_MS)}`, now)) return { status: "unchanged", to };
	const run = str(r.run);
	if (!r.daily && alreadySaid(id, text, run, now)) return { status: "unchanged", to };
	send(from, to, `Alert (${key}), yours to handle: ${text}\nFix it or check it.`, root);
	recordSent(id, text, run, now);
	const started = isLive(to, root) ? false : await startAsleep(to, root, now, deps.launch);
	return { status: "sent", to, ...(started ? { started } : {}) };
}

/** One "fixed" note, only for a key that was sent. */
function fixedNote(id: string, to: string, from: string, key: string, text: string, root: string): AlertReply {
	const sent = kvGet<Record<string, string>>(SENT, {});
	if (!(id in sent)) return { status: "not_open", to };
	delete sent[id]; kvSet(SENT, sent);
	send(from, to, `Alert fixed (${key}): ${text || "cleared"}.`, root);
	return { status: "fixed", to };
}

// Same alert: quiet, except one reminder every REMIND_MS (hub 12-14: "alert once, then quiet until it changes, or
// remind once every few hours"). A changed text (critical, a new process, cleared) is sent at once. An alert about a
// source run (a nightly) is never reminded: the same text from the same run was already said; a new run may say it again.
function alreadySaid(id: string, text: string, run: string, now: number): boolean {
	if (kvGet<Record<string, string>>(SENT, {})[id] !== text) return false;
	if (run) return kvGet<Record<string, string>>(SENT_RUN, {})[id] === run;
	return now - (kvGet<Record<string, number>>(SENT_AT, {})[id] ?? now) < REMIND_MS;
}

/** What was sent, when, by which process and session, and for which run. */
function recordSent(id: string, text: string, run: string, now: number) {
	kvSet(SENT, { ...kvGet<Record<string, string>>(SENT, {}), [id]: text });
	kvSet(SENT_META, { ...kvGet<Record<string, unknown>>(SENT_META, {}), [id]: { pid: process.pid, session: process.env.PI_SESSION_ID ?? "", at: now } });
	kvSet(SENT_AT, { ...kvGet<Record<string, number>>(SENT_AT, {}), [id]: now });
	if (run) kvSet(SENT_RUN, { ...kvGet<Record<string, string>>(SENT_RUN, {}), [id]: run });
}

/** dev-loop 12-21 ("one send"): several processes run the same health check; the first to insert the key sends, the rest
 * see it taken. One atomic INSERT OR IGNORE on phi.db kv; the key carries the text and the run (or reminder window). */
function claimOnce(key: string, now: number): boolean {
	return writable().prepare("INSERT OR IGNORE INTO kv(key,value,updated) VALUES(?,?,?)").run(key, "1", now).changes === 1;
}

const str = (v: unknown) => typeof v === "string" ? v.trim() : "";
function checked(r: AlertReq, root: string) {
	const [want, from, key, text] = [str(r.to), str(r.from), str(r.key), str(r.text).replace(/\s+/g, " ")];
	const missing = [["to", want], ["from", from], ["key", key], ...(r.fixed ? [] : [["text", text]])].find(([, v]) => !v);
	if (missing) throw new AlertError(`${missing[0]} needed`);
	const to = find(want, root);
	if (typeof to !== "string") throw new AlertError(to.error);
	return { to, from, key, text };
}

/** Start an asleep session in its folder, resuming its own session file; once per cooldown per session. */
export async function startAsleep(name: string, root: string, now: number, launch?: AlertDeps["launch"]): Promise<boolean> {
	const p = peerOf(name, root), recent = () => now - (kvGet<Record<string, number>>(STARTED, {})[name] ?? 0) < START_COOLDOWN_MS;
	if (!p?.cwd || recent()) return false;
	try { await requireNoLivePi(p.session, tmuxServer()); } catch (e) { throw new Error(`${e instanceof Error ? e.message : String(e)} Refusing to wake duplicate.`); }
	// Two processes can bring two alerts for one session at the same moment: the first to write the time starts it.
	const mine = locked(writable(), () => { if (recent()) return false; kvSet(STARTED, { ...kvGet<Record<string, number>>(STARTED, {}), [name]: now }); return true; });
	if (!mine) return false;
	await (launch ?? ((cwd, session) => launchPi(cwd, { session })))(p.cwd, p.session);
	return true;
}
