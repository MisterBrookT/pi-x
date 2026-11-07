import { knob } from "../core/knobs.ts";
/** The daily card review is due once the latest review.time (default 00:00) Asia/Shanghai, no DST, has passed since the last review. */
export function reviewDue(last: string | undefined, now = Date.now(), at = knob("review.time")): boolean {
	const DAY = 86_400_000, [h, m] = at.split(":").map(Number), OFF = 8 * 3_600_000 - (h * 60 + m) * 60_000;
	const midnight = Math.floor((now + OFF) / DAY) * DAY - OFF;  // the latest review time (Shanghai) at or before now
	return Date.parse(last ?? "0") < midnight;
}
/** The automatic review only runs when brook turns review.on true in knobs.json; off by default (brook cancelled it). */
export function reviewScheduled(last: string | undefined, now = Date.now()): boolean {
	return knob("review.on") === true && reviewDue(last, now);
}
