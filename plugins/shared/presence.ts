/**
 * Who answers a question (brook 11-11, "simplest version, no knobs"): brook is online when he sent a message in any
 * session (Mac or phone) in the last 30 min; then a question waits for his click. Offline, the first option is
 * picked at once and the session says which. The last-message time is phi.db kv "brook-last-message" (brook 11-20), shared by every session.
 * Only brook's own input marks it: Mac typing (input source "interactive") and phone messages (phi writes the same key).
 */
import { kvGet, kvSet } from "./phidb.ts";

export const BROOK_ONLINE_MIN = 30;

export function lastBrookMessage(): number | undefined {
	const n = Number(kvGet("brook-last-message", 0)); return Number.isFinite(n) && n > 0 ? n : undefined;
}
export function markBrookMessage(at = Date.now()): void {
	try { kvSet("brook-last-message", at); } catch {}
}
/** last defaults to the shared value; pass it to test the rule alone. */
export function brookOnline(now = Date.now(), last: number | undefined = lastBrookMessage()): boolean {
	return last !== undefined && now - last <= BROOK_ONLINE_MIN * 60_000;
}
export const offlineNote = (picked: string) => `brook is offline (no message in ${BROOK_ONLINE_MIN} min): picked "${picked}"`;
