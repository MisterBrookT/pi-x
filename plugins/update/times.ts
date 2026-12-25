// Merge to sessions (tools 2026-12-25: "merge to live in 3 min" counts until brook's open sessions run it). scripts/update.mjs marks a
// version with when it was merged (.merged) and went live (.live-at); each session records when it loaded (~/.pix/run/<pid>.json).
// The last session to arrive writes one row to logs/merge-to-sessions.jsonl: {sha, merged, live, allOn, n}, the shape phi uses too.
// `replaced`: when the next version went live before every session ran this one (then allOn is null). `hand`: started by a person, not follow.mjs.
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

export const timesLog = (home: string) => join(home, "logs", "merge-to-sessions.jsonl");
const num = (file: string) => { try { const n = Number(readFileSync(file, "utf8")); return Number.isFinite(n) && n > 0 ? n : undefined; } catch { return undefined; } };
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code !== "ESRCH"; } };

/** One row per version, written once: the marker is taken first, so two sessions arriving together write one row. */
export function writeRow(home: string, dir: string, row: { merged: number; live: number; allOn: number | null; n?: number; replaced?: number }): boolean {
	try { writeFileSync(join(dir, ".measured"), "", { flag: "wx" }); } catch { return false; }
	mkdirSync(dirname(timesLog(home)), { recursive: true });
	writeFileSync(timesLog(home), `${JSON.stringify({ sha: basename(dir), ...row, ...(existsSync(join(dir, ".by-hand")) ? { hand: true } : {}) })}\n`, { flag: "a" });
	return true;
}

type Load = { root?: string; loadedAt?: number; child?: boolean };
/** The records of the sessions alive now, without subagents: one cannot reload, it ends on the version it started with. Undefined when one cannot be read. */
function sessionLoads(run: string): Load[] | undefined {
	const pids = (existsSync(run) ? readdirSync(run) : []).map(f => Number(/^(\d+)\.json$/.exec(f)?.[1])).filter(pid => pid && alive(pid));
	try { return pids.map(pid => JSON.parse(readFileSync(join(run, `${pid}.json`), "utf8")) as Load).filter(row => !row.child); } catch { return undefined; }
}

/** After a session wrote its record: when every alive session runs the live version, log merge -> last load. */
export function noteAllOn(home: string): boolean {
	let live: string; try { live = realpathSync(join(home, "live")); } catch { return false; }
	const merged = num(join(live, ".merged")), at = num(join(live, ".live-at"));
	if (!merged || !at || existsSync(join(live, ".measured"))) return false;
	const rows = sessionLoads(join(home, "run"));
	if (!rows?.length || rows.some(r => r.root !== live || !Number.isFinite(r.loadedAt))) return false;
	return writeRow(home, live, { merged, live: at, allOn: Math.max(...rows.map(r => r.loadedAt!)), n: rows.length });
}
