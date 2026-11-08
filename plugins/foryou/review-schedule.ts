import { knob } from "../core/knobs.ts";
/** The nightly pile run is due once the latest 4u.dailyAt (default 00:00) Asia/Shanghai, no DST, has passed since the last review. */
export function reviewDue(last: string | undefined, now = Date.now(), at = knob("4u.dailyAt")): boolean {
	const DAY = 86_400_000, [h, m] = at.split(":").map(Number), OFF = 8 * 3_600_000 - (h * 60 + m) * 60_000;
	const midnight = Math.floor((now + OFF) / DAY) * DAY - OFF;  // the latest review time (Shanghai) at or before now
	return Date.parse(last ?? "0") < midnight;
}


/** The nightly pile run (brook 11-09: "nightly run only at 00:00, never on restart"). No stamp yet (first start, or
 *  only the old hourly @review): not due; the caller stamps now and waits for the next slot. Due only within 3 h after
 *  the slot, so a daemon restart later in the day never catches up a missed night into brook's live chat. */
export const NIGHT_WINDOW_MS = 3 * 3_600_000;
export function nightDue(last: string | undefined, now = Date.now(), at = knob("4u.dailyAt")): boolean {
	if (!last) return false;
	const DAY = 86_400_000, [h, m] = at.split(":").map(Number), OFF = 8 * 3_600_000 - (h * 60 + m) * 60_000;
	const slot = Math.floor((now + OFF) / DAY) * DAY - OFF;
	return Date.parse(last) < slot && now - slot < NIGHT_WINDOW_MS;
}
