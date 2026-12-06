// brook 11-20: "CPU/memory monitor": each Phi process records its own CPU % and memory (RSS, heap) into phi.db log
// kind `proc-usage` once a minute, with session id/name and cwd. process.cpuUsage()/memoryUsage() deltas, no ps.
// Rows keep 7 days (phidb LOG_KEEP_KIND_MS); `npm run usage` prints per-session avg/max over the last hour and day.
import { logAdd, prune } from "../core/phidb.ts";

const USAGE_KIND = "proc-usage";
const USAGE_MS = 60_000;
export type UsageRow = { pid: number; session?: string; name?: string; cwd: string; cpu: number; rss: number; heap: number; child?: boolean };

/** A sampler: each call returns CPU % since the previous call (100 = one full core) and memory in MB. @public */
export function usageSampler(cpu = () => process.cpuUsage(), mem = () => process.memoryUsage(), clock = () => performance.now()) {
	let lastCpu = cpu(), lastT = clock();
	return () => {
		const c = cpu(), t = clock(), wall = Math.max(1, t - lastT);
		const used = (c.user - lastCpu.user + c.system - lastCpu.system) / 1000;
		lastCpu = c; lastT = t;
		const m = mem();
		return { cpu: Math.round(used / wall * 1000) / 10, rss: Math.round(m.rss / 1048576), heap: Math.round(m.heapUsed / 1048576) };
	};
}

/** @public used by tests via jiti */
export function recordUsage(sample: ReturnType<ReturnType<typeof usageSampler>>, who: { session?: string; name?: string; cwd?: string }, at = Date.now(), h?: string): UsageRow {
	const row: UsageRow = { pid: process.pid, session: who.session, name: who.name, cwd: who.cwd ?? process.cwd(), ...sample, ...(process.env.PI_SUBAGENT_CHILD ? { child: true } : {}) };
	logAdd(USAGE_KIND, row, at, h);
	return row;
}

/** Started once per process (named timer, so /reload replaces it); prunes old rows about once an hour. */
export function startUsage(who: () => { session?: string; name?: string; cwd?: string }, every: (fn: () => void, ms: number) => unknown) {
	const sample = usageSampler();
	let n = 0;
	every(() => { recordUsage(sample(), who()); if (n++ % 60 === 0) prune(); }, USAGE_MS);
}
