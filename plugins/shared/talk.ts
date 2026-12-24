// /talk (brook 11-08): while on, job reports and session replies queue instead of interrupting the talk with brook;
// the footer shows "talk mode". /talk again turns it off and the queue comes in at once, in arrival order.
// phi has its own code on the same state for messages it sends itself, so the shape of __phiTalk and the kv value are shared.
// State lives on globalThis so a /reload (same process, new modules) keeps it, and in phi.db kv "talk:<session>" so a
// restart keeps it too (brook 11-09: "do we in talk mode? I cannot see it in status line, which i asked yesterday").
import { kvGet, kvSet } from "./phidb.ts";
type Msg = { customType: string; content: unknown; display?: boolean; details?: unknown };
type Opts = { triggerTurn?: boolean; deliverAs?: "steer" | "followUp" | "nextTurn" } | undefined;
type Send = (m: Msg, o?: Opts) => void;
export interface Queued { id: string; at: number; m: Msg; o: Opts }
interface Talk { on: boolean; queue: Queued[]; seq?: number; send?: Send; listener?: () => void; session?: string }
const g = globalThis as { __phiTalk?: Talk };
const talk = (): Talk => (g.__phiTalk ??= { on: false, queue: [] });

export const TALK_STATUS = "phi-talk";
export const talkOn = () => talk().on;
export const talkQueued = () => talk().queue.length;
/** The footer words: just "talk mode" (brook 11-09: drop the queued count). */
export const talkText = () => talk().on ? "talk mode" : "";
/** One listener (the footer status); a reload replaces it, so no stale UI is kept. */
export const onTalkChange = (f: () => void) => { talk().listener = f; };
/** phi.db kv key of a session's talk state (brook 11-20; was ~/.phi/talk/<session>.json). */
const talkKey = (session: string) => `talk:${session.replace(/[^\w.-]/g, "_")}`;
const save = () => {
	const t = talk(); if (!t.session) return;
	try { kvSet(talkKey(t.session), { on: t.on, queue: t.queue }); } catch { /* */ }
};
/** At session start: this session's talk state from its file (on, and what was queued), and the sender for later delivery. */
export function loadTalk(session: string, send?: Send) {
	const t = talk(); t.session = session; if (send) t.send = send;
	try { const j = kvGet<{ on?: boolean; queue?: Queued[] } | null>(talkKey(session)) ?? {}; t.on = j.on === true; t.queue = Array.isArray(j.queue) ? j.queue : []; } catch { t.on = false; t.queue = []; }
	changed(false);
}
const changed = (persist = true) => { if (persist) save(); try { talk().listener?.(); } catch { /* */ } };

/** Send now, or hold it while talk is on. `send` is pi.sendMessage of the caller. */
export function talkSend(send: Send, m: Msg, o?: Opts) {
	const t = talk();
	t.send = send;
	if (!t.on) { send(m, o); return; }
	t.seq = (t.seq ?? 0) + 1;
	t.queue.push({ id: `q${t.seq}`, at: Date.now(), m, o }); changed();
}
// brook 11-11: "show a quiet 'queue N' count in the row above the input, only when N>0".
export const TALK_QUEUE_STATUS = "phi-talk-queue";
export const talkQueueText = () => talk().queue.length ? `queue ${talk().queue.length}` : "";
/** One line per queued item, for talk_queue list. */
const flat = (c: unknown) => typeof c === "string" ? c : Array.isArray(c) ? c.map(x => (x as { text?: string })?.text ?? "").join(" ") : "";
const label = (x: Queued) => (x.m.details as { inject?: { kind?: string } } | undefined)?.inject?.kind ?? x.m.customType.replace(/^phi-/, "");
export const talkQueueList = () => talk().queue.map(x => ({ id: x.id ?? "", at: x.at, kind: label(x), summary: flat(x.m.content).replace(/\s+/g, " ").slice(0, 120) }));
/** The full text of one item; it stays queued. */
export const talkQueueRead = (id: string) => { const x = talk().queue.find(q => q.id === id); return x ? flat(x.m.content) : undefined; };
/** The one batch message delivered when talk mode ends (an injection row, rendered by the chat plugin). */
export const TALK_QUEUE_MSG = "phi-talk-queue";
const batch = (q: Queued[]): Msg => {
	const text = `[talk mode ended: ${q.length} queued item${q.length > 1 ? "s" : ""}, in arrival order]\n\n` + q.map((x, i) => `${i + 1}. ${label(x)} (${new Date(x.at || Date.now()).toTimeString().slice(0, 5)})\n${flat(x.m.content)}`).join("\n\n");
	return { customType: TALK_QUEUE_MSG, content: text, display: true, details: { items: q.length, inject: { kind: "talk queue", summary: `${q.length} item${q.length > 1 ? "s" : ""} queued during talk mode` } } };
};
/** Turn talk on/off (toggle when no arg). Off delivers the queue as one batch message (brook 11-11), one turn when any item wanted one. */
export function setTalk(on = !talk().on): { on: boolean; delivered: number } {
	const t = talk(); t.on = on;
	let delivered = 0;
	if (!on && t.queue.length) {
		const q = t.queue.splice(0), wake = q.some(x => x.o?.triggerTurn);
		t.send?.(batch(q), wake ? { triggerTurn: true, deliverAs: "followUp" } : { triggerTurn: false }); delivered = q.length;
	}
	changed();
	return { on, delivered };
}
