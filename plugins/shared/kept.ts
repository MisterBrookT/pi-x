// Messages that wait for the running turn (chat, job and subagent results) are kept in phi.db until they are in the session.
// tools 2026-12-26: 5 of 223 chat messages never reached the receiver. Pi holds them in memory until the turn's next step, and
// cutting the turn (an update's reload, Esc) empties that queue. So each gets an id (`details.kept`) and stays in
// kv `kept:<session>` until an entry of the session has that id. What is missing is added when the turn has ended, or sent
// again when the session opens. The same id is never sent twice.
import { existsSync } from "node:fs";
import { randomUUID } from "node:crypto";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { quietly } from "./host-services.ts";
import { kvDel, kvGet, kvSet } from "./phidb.ts";

type Pi = Pick<ExtensionAPI, "sendMessage" | "events">;
type Message = Parameters<ExtensionAPI["sendMessage"]>[0];
type Options = Parameters<ExtensionAPI["sendMessage"]>[1];
type Session = ExtensionContext["sessionManager"];
export interface Kept { id: string; m: Message; o: Options }

/** Asked on the session's event bus, answered at once by keepMessages: one process may hold several sessions. */
const ASK = "pix:kept-session";
const sessionOf = (pi: Pi) => { const q: { session?: Session } = {}; pi.events?.emit(ASK, q); return q.session; };

const keyOf = (s: Session) => `kept:${s.getSessionId()}`;
const load = (s: Session) => kvGet<Kept[]>(keyOf(s), []);
const save = (s: Session, list: Kept[]) => { if (list.length) kvSet(keyOf(s), list); else kvDel(keyOf(s)); };
const idOf = (details: unknown) => (details as { kept?: string } | undefined)?.kept;
const saved = (s: Session) => new Set(s.getEntries().map(e => e.type === "custom_message" ? idOf(e.details) : undefined));
/** Pi writes no session file before the first user message or answer; until then nothing is safe. */
const onDisk = (s: Session) => { const file = s.getSessionFile(); return !file || existsSync(file); };

/** The kept messages the session does not have yet; the others are done and dropped. */
function missing(s: Session): Kept[] {
	const list = load(s);
	if (!list.length) return [];
	const have = saved(s), left = list.filter(k => !have.has(k.id));
	if (left.length < list.length && onDisk(s)) save(s, left);
	return left;
}

/** Keep `m` under `id`; false when it was sent before. */
function keep(s: Session, id: string, m: Message, o: Options): boolean {
	const list = load(s);
	if (list.some(k => k.id === id) || saved(s).has(id)) return false;
	save(s, [...list, { id, m, o }]);
	return true;
}

/** pi.sendMessage; a message that has to wait for a turn is kept first. One whose `details.kept` was sent before is skipped. */
export function sendKept(pi: Pi, m: Message, o: Options): void {
	const session = o?.triggerTurn || o?.deliverAs ? sessionOf(pi) : undefined;
	if (!session) { pi.sendMessage(m, o); return; }
	const id = idOf(m.details) ?? randomUUID().slice(0, 8), message = { ...m, details: { ...(m.details as object | undefined), kept: id } };
	let first = true;
	try { first = keep(session, id, message, o); } catch { /* phi.db cannot be written: sent all the same */ }
	if (first) pi.sendMessage(message, o);
}

/** Registered by the chat plugin, before it reads new mail: older messages come first. `reopen` may change what a session that opens is sent again. */
export function keepMessages(pi: ExtensionAPI, reopen: (list: Kept[]) => Kept[] = list => list): void {
	let session: Session | undefined;
	pi.events?.on(ASK, q => { (q as { session?: Session }).session = session; });
	pi.on("session_start", (_e, ctx) => {
		session = ctx.sessionManager;
		for (const k of reopen(missing(ctx.sessionManager))) pi.sendMessage(k.m, k.o);
	});
	pi.on("agent_settled", (_e, ctx) => {
		// Only Pi's terminal empties the queue when a turn is cut.
		if (!missing(ctx.sessionManager).length || ctx.mode !== "tui") return;
		// A moment later: /compact cuts the turn too, but keeps the queue and is busy by then; its messages come with the next turn.
		// brook pressed Esc to stop, so they are only added; a reload that comes first leaves them to session_start.
		setTimeout(quietly(() => {
			if (!ctx.isIdle()) return;
			for (const k of missing(ctx.sessionManager)) pi.sendMessage(k.m, { triggerTurn: false });
			missing(ctx.sessionManager);
		}, pi), 0);
	});
}
