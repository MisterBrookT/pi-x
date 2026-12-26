// How long a real subagent child takes to send its first request, for tests that start or resume one.
// 2026-12-25 (agreed with tools): slow starts are a known problem on brook's Mac (75 s seen), so the wait is 90 s; a dead runner
// fails at once; each wait is a row in ~/.phi/timings.jsonl.
import { loadavg } from "node:os";
import { availableMb, logTiming, TIMINGS } from "../../scripts/test-run.mjs";

export const START_WAIT_MS = 90_000;
const alive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; } };

/** Wait for `check`. `runner()` is the run's status.json ({pid, state}) or undefined; its process gone before `check` holds = an error at once. */
export async function childStart(kind, check, runner, { waitMs = START_WAIT_MS, log = TIMINGS } = {}) {
	const t0 = Date.now(), row = ok => logTiming([{ name: `subagent ${kind}`, ms: Date.now() - t0, ok, load: +loadavg()[0].toFixed(1), freeMb: availableMb() }], log);
	for (;;) {
		const s = runner(), gone = typeof s?.pid === "number" && !alive(s.pid); // read before `check`: it may finish and leave in between
		if (check()) { row(true); return Date.now() - t0; }
		if (gone) { row(false); throw new Error(`subagent ${kind}: the runner (pid ${s.pid}, state ${s.state}) ended before the child's first request`); }
		if (Date.now() - t0 > waitMs) { row(false); throw new Error(`subagent ${kind}: no first request in ${waitMs / 1000} s (slow starts are a known problem; load and free memory are in ~/.phi/timings.jsonl)`); }
		await new Promise(r => setTimeout(r, 50));
	}
}
