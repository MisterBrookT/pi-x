// A subagent that ends just before its session restarts leaves its result on disk. pi-subagents then adds it at the next start
// without a turn (`primeExistingResults({ triggerTurn: !recovering })`), so the parent that waits for it never goes on (2026-12-26:
// 3 of 3 restarts). After our own restart or a reload the result asks for a turn, as it would have without the restart.
// Quiet as before: a session opened again later, and a parent whose last turn was stopped with Esc.
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

const COMPLETE = "subagent:async-complete"; // pi-subagents' SUBAGENT_ASYNC_COMPLETE_EVENT
type Done = { triggerTurn?: boolean; awaitedByWorkflow?: boolean };

function stopped(ctx: ExtensionContext): boolean {
	const last = ctx.sessionManager.getBranch().findLast(e => e.type === "message");
	return last?.type === "message" && last.message.role === "assistant" && last.message.stopReason === "aborted";
}

/** pi.events for pi-subagents. Call it before pi-subagents registers: its own session_start hands out the saved results.
 *  `restarted`: this process took over from one that restarted (shared/subagent-owner.ts). */
export function wakingEvents(pi: Pick<ExtensionAPI, "events" | "on">, restarted: boolean): ExtensionAPI["events"] {
	let wake = false, first = restarted;
	pi.on("session_start", (e, ctx) => { wake = (first || e.reason === "reload") && !stopped(ctx); first = false; });
	const { events } = pi;
	return {
		...events,
		on: (channel, handler) => events.on(channel, handler),
		emit: (channel, data) => {
			const done = data as Done;
			events.emit(channel, wake && channel === COMPLETE && done?.triggerTurn === false && !done.awaitedByWorkflow ? { ...done, triggerTurn: true } : data);
		},
	};
}
