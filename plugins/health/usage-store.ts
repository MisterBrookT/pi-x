// Phi-only: one row a minute per process in phi.db log kind `proc-usage`, with session id/name and cwd. Rows keep 7 days
// (phidb LOG_KEEP_KIND_MS); `npm run usage` prints per-session avg/max over the last hour and day.
import { logAdd, prune } from "../shared/phidb.ts";
import { usageSampler, type UsageRow } from "./usage.ts";

const USAGE_KIND = "proc-usage";
const USAGE_MS = 60_000;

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
