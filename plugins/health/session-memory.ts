// tools 2026-12-26: three sessions ran out of memory (limit about 1.9 GB, shared/launch.ts) after growing for a night, and nobody was
// told. The numbers were there: every Phi process saves its heap once a minute (usage-store.ts).
import { logRead } from "../shared/phidb.ts";
import type { Result } from "./runner.ts";
import type { UsageRow } from "./usage.ts";

const WARN_MB = 1200, WINDOW_MS = 10 * 60_000, MIN_ROWS = 5;

/** One result per running session: failing when its heap stayed above WARN_MB for the last 10 min, so a peak that is freed again says
 *  nothing. The text has no number and `run` is the process: one alert per process, however long it lasts. */
export function checkSessionMemory(now = Date.now(), read = (since: number) => logRead<UsageRow>("proc-usage", since)): Result[] {
	const by = new Map<string, UsageRow[]>();
	for (const { data } of read(now - WINDOW_MS)) if (data.name && !data.child) by.set(data.name, [...by.get(data.name) ?? [], data]);
	return [...by].map(([name, all]) => {
		const id = `session-memory:${name}`, pid = all.at(-1)!.pid, rows = all.filter(r => r.pid === pid);
		if (rows.length < MIN_ROWS) return { id, skip: true };
		if (Math.min(...rows.map(r => r.heap)) <= WARN_MB) return { id };
		return { id, run: String(pid), fail: `session ${name} holds over ${WARN_MB / 1000} GB of memory and ends at about 1.9 GB; restart it when it is idle (session restart), its conversation is kept` };
	});
}
