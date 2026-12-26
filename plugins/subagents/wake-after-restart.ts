// A subagent that ends just before its session restarts leaves its result on disk. pi-subagents then adds it at the next start
// without a turn (`primeExistingResults({ triggerTurn: !recovering })`), so the parent that waits for it never goes on (2026-12-26:
// 3 of 3 restarts). After our own restart or a reload the result asks for a turn, as it would have without the restart.
// Quiet as before: a session opened again later, a parent whose last turn was stopped with Esc, and a scheduled run that went well.
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

type Send = ExtensionAPI["sendMessage"];
type Message = Parameters<Send>[0];
type Run = { source?: string; status?: string; scheduleOrigin?: unknown };

/** A finished background run that pi-subagents only adds. One it holds back itself (Esc, compaction, another wake) says "Parent action". */
function onlyAdded(m: Message, o: Parameters<Send>[1]): boolean {
	const runs = (m.details as { runs?: Run[] } | undefined)?.runs;
	return m.customType === "subagent-notify" && o?.triggerTurn === false && typeof m.content === "string" && !m.content.includes("\nParent action: ")
		&& !!runs?.some(r => r.source !== "foreground" && !(r.scheduleOrigin && r.status === "completed"));
}
function stopped(ctx: ExtensionContext): boolean {
	const last = ctx.sessionManager.getBranch().findLast(e => e.type === "message");
	return last?.type === "message" && last.message.role === "assistant" && last.message.stopReason === "aborted";
}

/** Wraps the send pi-subagents uses. `restarted`: this process took over from one that restarted (shared/subagent-owner.ts). */
export function wakeAfterRestart(pi: Pick<ExtensionAPI, "on">, restarted: boolean): (send: Send) => Send {
	let ctx: ExtensionContext | undefined, first = restarted;
	pi.on("session_start", (e, c) => { ctx = first || e.reason === "reload" ? c : undefined; first = false; });
	return send => (m, o) => send(m, ctx && onlyAdded(m, o) && !stopped(ctx) ? { ...o, triggerTurn: true } : o);
}
