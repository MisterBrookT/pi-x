// Results nobody was told: the session of a job never came back (disk.ts). The health run (health/runner.ts) names them to the owner
// once, an hour after the job ended, and deletes the folders of finished business after 7 days.
import { readdirSync, rmdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { kvGet } from "../shared/phidb.ts";
import { type DiskState, folderId, isTold, jobsRoot, ownerOf, readJob, sessionJobs, stateOf } from "./disk.ts";

const HOUR = 3_600_000, KEEP_MS = 7 * 24 * HOUR;
const mtime = (file: string) => { try { return statSync(file).mtimeMs; } catch { return undefined; } };

type Left = { id: string; run?: string; fail?: string };
const endedAt = (dir: string) => ["exit", "ended", "log"].map(f => mtime(join(dir, f))).find(t => t !== undefined);

const HOW = {
	ended: (s: DiskState) => `ended with exit code ${s.is === "ended" ? s.code : ""}`, stopped: (s: DiskState) => `was ended (${s.is === "stopped" ? s.why : ""})`,
	lost: () => "was lost", waiting: () => "never started",
};
/** The keys of the alerts that are open now (chat/alert.ts): only those need a "fixed". */
const openAlerts = () => new Set(Object.keys(kvGet<Record<string, string>>("alert-sent", {})).map(k => k.split("\n")[1]));

/** One ended job: nothing to say, its alert is over (no `fail`), or a result nobody heard. */
function look(session: string, dir: string, now: number, open: Set<string | undefined>): Left | undefined {
	const age = now - (endedAt(dir) ?? now), id = `job-left:${folderId(dir)}`, s = stateOf(dir, now);
	if (s.is === "running") return undefined;
	const told = isTold(dir);
	if (told || (s.is === "stopped" && s.why === "stopped")) {
		if (age > KEEP_MS) rmSync(dir, { recursive: true, force: true });
		return open.has(id) ? { id } : undefined;
	}
	if (age < HOUR || ownerOf(dir)) return undefined; // its Pi lives and will tell it
	const j = readJob(dir);
	return { id, run: folderId(dir), fail: `a job of session ${j?.session || session} ${HOW[s.is](s)} and the session never came back to hear it: ${j?.command.slice(0, 120)}. Its output: ${join(dir, "log")}; opening the session tells it too` };
}

export function leftJobs(now = Date.now(), root = jobsRoot(), open = openAlerts()): Left[] {
	let sessions: string[]; try { sessions = readdirSync(root); } catch { return []; }
	return sessions.flatMap(session => {
		const found = sessionJobs(session, root).map(dir => look(session, dir, now, open)).filter(x => x !== undefined);
		if (now - (mtime(join(root, session, "restart")) ?? now) > HOUR) rmSync(join(root, session, "restart"), { force: true }); // a note of a minute (disk.ts)
		try { rmdirSync(join(root, session)); } catch { /* not empty */ }
		return found;
	});
}
