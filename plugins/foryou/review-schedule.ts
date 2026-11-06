/** The daily card review is due once the latest 00:00 Asia/Shanghai (16:00 UTC; no DST) has passed since the last review. */
export function reviewDue(last: string | undefined, now = Date.now()): boolean {
	const DAY = 86_400_000, OFF = 8 * 3_600_000;
	const midnight = Math.floor((now + OFF) / DAY) * DAY - OFF;
	return Date.parse(last ?? "0") < midnight;
}
