// Merge to sessions (tools 2026-12-25: "merge to live in 3 min" counts until brook's open sessions run it). scripts/update.mjs marks a
// version with when it was merged (.merged) and went live (.live-at); each session records when it loaded (~/.pix/run/<pid>.json).
// The last session to arrive writes one row to logs/merge-to-sessions.jsonl: {sha, merged, live, allOn, n}, the shape phi uses too.
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

export const timesLog = (home: string) => join(home, "logs", "merge-to-sessions.jsonl");
const num = (file: string) => { try { const n = Number(readFileSync(file, "utf8")); return Number.isFinite(n) && n > 0 ? n : undefined; } catch { return undefined; } };
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code !== "ESRCH"; } };

/** One row per version, written once: the marker is taken first, so two sessions arriving together write one row. */
export function writeRow(home: string, dir: string, row: { merged: number; live: number; allOn: number | null; n?: number }): boolean {
	try { writeFileSync(join(dir, ".measured"), "", { flag: "wx" }); } catch { return false; }
	mkdirSync(dirname(timesLog(home)), { recursive: true });
	writeFileSync(timesLog(home), `${JSON.stringify({ sha: basename(dir), ...row })}\n`, { flag: "a" });
	return true;
}

/** After a session wrote its record: when every alive session runs the live version, log merge -> last load. */
export function noteAllOn(home: string): boolean {
	let live: string; try { live = realpathSync(join(home, "live")); } catch { return false; }
	const merged = num(join(live, ".merged")), at = num(join(live, ".live-at"));
	if (!merged || !at || existsSync(join(live, ".measured"))) return false;
	const run = join(home, "run"), loads: number[] = [];
	for (const f of existsSync(run) ? readdirSync(run) : []) {
		const pid = Number(/^(\d+)\.json$/.exec(f)?.[1]);
		if (!pid || !alive(pid)) continue;
		let row: { root?: string; loadedAt?: number } | undefined; try { row = JSON.parse(readFileSync(join(run, f), "utf8")); } catch { return false; }
		if (row?.root !== live || !Number.isFinite(row.loadedAt)) return false;
		loads.push(row.loadedAt!);
	}
	return loads.length > 0 && writeRow(home, live, { merged, live: at, allOn: Math.max(...loads), n: loads.length });
}
