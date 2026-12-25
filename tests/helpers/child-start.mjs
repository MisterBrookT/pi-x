// How long a real subagent child takes to send its first request, for tests that start or resume one.
// 2026-12-25 (agreed with tools): slow starts are a known problem on brook's Mac (75 s seen), so the wait is 90 s; a dead runner
// fails at once; each wait is a row in ~/.phi/timings.jsonl; a median over 20 s across the last 7 nights is red.
import { readFileSync } from "node:fs";
import { loadavg } from "node:os";
import { availableMb, fullRunAllowed, logTiming, TIMINGS } from "../../scripts/test-run.mjs";

export const START_WAIT_MS = 90_000, SLOW_MS = 20_000, NIGHTS = 7;
const alive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; } };

/** Wait for `check`. `runner()` is the run's status.json ({pid, state}) or undefined; its process gone before `check` holds = an error at once. */
export async function childStart(kind, check, runner, { waitMs = START_WAIT_MS, log = TIMINGS, night = fullRunAllowed() } = {}) {
	const t0 = Date.now(), row = ok => logTiming([{ name: `subagent ${kind}`, ms: Date.now() - t0, ok, night, load: +loadavg()[0].toFixed(1), freeMb: availableMb() }], log);
	for (;;) {
		const s = runner(), gone = typeof s?.pid === "number" && !alive(s.pid); // read before `check`: it may finish and leave in between
		if (check()) { row(true); return Date.now() - t0; }
		if (gone) { row(false); throw new Error(`subagent ${kind}: the runner (pid ${s.pid}, state ${s.state}) ended before the child's first request`); }
		if (Date.now() - t0 > waitMs) { row(false); throw new Error(`subagent ${kind}: no first request in ${waitMs / 1000} s (slow starts are a known problem; load and free memory are in ~/.phi/timings.jsonl)`); }
		await new Promise(r => setTimeout(r, 50));
	}
}

/** The verdict over the last nights: one value a night (its slowest), red when their median is over SLOW_MS. */
export function startTrend(kind, log = TIMINGS) {
	let rows = []; try { rows = readFileSync(log, "utf8").split("\n").filter(l => l.includes(`"subagent ${kind}"`)).map(l => JSON.parse(l)).filter(r => r.night); } catch { /* no log yet */ }
	const byNight = new Map(); for (const r of rows) { const d = String(r.at).slice(0, 10); byNight.set(d, Math.max(byNight.get(d) ?? 0, r.ms)); }
	const last = [...byNight].sort(([a], [b]) => a < b ? -1 : 1).slice(-NIGHTS).map(([, ms]) => ms), s = [...last].sort((a, b) => a - b), median = s[Math.floor(s.length / 2)];
	const text = `subagent ${kind}: ${last.length} of ${NIGHTS} nights${last.length ? `, median ${(median / 1000).toFixed(1)} s, limit ${SLOW_MS / 1000} s` : ""}`;
	return { red: last.length === NIGHTS && median > SLOW_MS, text: last.length === NIGHTS && median > SLOW_MS ? `${text}: slow starts, the known problem, are now the normal case` : text };
}
