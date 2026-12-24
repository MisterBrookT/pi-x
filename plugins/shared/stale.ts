// brook 11-12: after a /reload Pi invalidates the old plugin instance, and any use of its pi or ctx throws. A callback the
// plugin armed itself (a timer, a socket, a child process, a promise) still fires, and its error has no caller, so Pi exits.
// brook 12-10: the same from "database is locked" in a timer. Rule: such a callback goes through quietly() (or its body
// through quiet()): the stale error is dropped, any other is logged (phi.db log "health", {timerError}) and dropped.
import { isStale } from "./host-services.ts";
import { logAdd } from "./phidb.ts";

const REPORT_EVERY_MS = 10 * 60_000;
const g = globalThis as typeof globalThis & { __phiTimerErrors?: Map<string, number> };
const reported = (): Map<string, number> => (g.__phiTimerErrors ??= new Map());
/** One health row per message per 10 min; never throws (the db may be the problem). */
function report(error: unknown, now = Date.now()): void {
	if (isStale(error)) return;
	const message = String((error as Error)?.message ?? error).slice(0, 300), seen = reported();
	if (now - (seen.get(message) ?? -Infinity) < REPORT_EVERY_MS) return;
	seen.set(message, now);
	const stack = String((error as Error)?.stack ?? "").split("\n").slice(0, 6).join("\n");
	try { logAdd("health", { at: new Date(now).toISOString(), timerError: message, stack }); } catch { console.error(`[pi-x] callback error: ${message}`); }
}

/** Run fn; an error (or a rejection, when fn returns a promise) is reported and gives undefined. */
export function quiet<T>(fn: () => T): T | undefined {
	try {
		const r = fn();
		if (r instanceof Promise) return r.then(undefined, (e: unknown) => { report(e); return undefined; }) as T;
		return r;
	} catch (error) { report(error); return undefined; }
}
export const quietly = <A extends unknown[], T>(fn: (...args: A) => T) => (...args: A): T | undefined => quiet(() => fn(...args));
