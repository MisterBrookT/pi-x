// tools 2026-12-26: three sessions ran out of memory (limit about 1.9 GB, shared/launch.ts) after growing for a night, and nobody was
// told. The numbers were there: every Phi process saves its heap once a minute (usage-store.ts).
import { kvGet, kvSet, logRead } from "../shared/phidb.ts";
import type { Result } from "./runner.ts";
import type { UsageRow } from "./usage.ts";

const WARN_MB = 1200, CLEAR_MB = 1000, WINDOW_MS = 10 * 60_000, MIN_ROWS = 5;
const OPEN = "health-session-memory"; // session name -> the climb already told
type Climb = { pid: number; heap: number; at: number };

/** One result per running session: failing when its heap stayed above WARN_MB for the last 10 min, so a peak that is freed again says
 *  nothing; over once it was below CLEAR_MB. The text keeps the heap the climb was first seen at, so one climb is one alert. */
export function checkSessionMemory(now = Date.now(), read = (since: number) => logRead<UsageRow>("proc-usage", since)): Result[] {
	const by = new Map<string, UsageRow[]>(), open = kvGet<Record<string, Climb>>(OPEN, {}), before = JSON.stringify(open);
	for (const { data } of read(now - WINDOW_MS)) if (data.name && !data.child) by.set(data.name, [...by.get(data.name) ?? [], data]);
	const results = [...by].map(([name, all]): Result => {
		const id = `session-memory:${name}`, last = all.at(-1)!, rows = all.filter(r => r.pid === last.pid);
		if (rows.length < MIN_ROWS) return { id, skip: true };
		const low = Math.min(...rows.map(r => r.heap)), was = open[name]?.pid === last.pid ? open[name] : undefined;
		if (low < CLEAR_MB || (!was && low <= WARN_MB)) { delete open[name]; return { id }; }
		const climb = open[name] = was ?? { pid: last.pid, heap: last.heap, at: now };
		return { id, run: `${climb.pid} ${climb.at}`, fail: `session ${name} holds ${(climb.heap / 1000).toFixed(1)} GB of memory (alert above ${WARN_MB / 1000} GB, it ends at about 1.9 GB); restart it when it is idle (session restart), its conversation is kept` };
	});
	if (JSON.stringify(open) !== before) kvSet(OPEN, open);
	return results;
}
