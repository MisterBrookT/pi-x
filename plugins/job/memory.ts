// brook 12-18: a memory guard on `job`. A job's process tree (its shell and every descendant) above knobs.jobs.warnGB
// warns its session once; above knobs.jobs.killGB it is killed and its end message says why. The pid comes from the job's
// own folder (disk.ts), so a Pi that takes the job over after a crash or a restart watches it too.
// brook 12-19: also a process-count cap: above 80% of knobs.jobs.maxProcs it warns once, above the cap the tree is killed.
// phi-jobs/<file>.json in the temp folder holds its pid, label and session, so /health mac can group processes to it.
import { execFile } from "node:child_process";
import { quietly, quiet } from "../shared/host-services.ts";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JOB_DEFAULTS, type JobKnobs } from "./defaults.ts";

/** Resident memory (KB) and process count of `pid` and all its descendants, or undefined when it can't be read. */
export type TreeUse = { kb: number; procs: number };
export type TreeRead = (pid: number) => Promise<TreeUse | undefined>;
/** Sum a `ps -A -o pid=,ppid=,rss=` listing over `pid`'s tree. */
export function treeUse(text: string, pid: number): TreeUse | undefined {
	const kids = new Map<number, number[]>(), rss = new Map<number, number>();
	for (const line of text.split("\n")) {
		const [p, pp, r] = line.trim().split(/\s+/).map(Number);
		if (!p) continue;
		rss.set(p, r ?? 0);
		kids.set(pp!, [...kids.get(pp!) ?? [], p]);
	}
	if (!rss.has(pid)) return undefined;
	let kb = 0, procs = 0;
	for (const todo = [pid]; todo.length;) { const p = todo.pop()!; kb += rss.get(p) ?? 0; procs++; todo.push(...kids.get(p) ?? []); }
	return { kb, procs };
}
export const psTree: TreeRead = (pid) => new Promise(done => execFile("ps", ["-A", "-o", "pid=,ppid=,rss="], { timeout: 5000 }, quietly((e, out) => done(e ? undefined : treeUse(String(out), pid)))));

/** One .json per watched job (read by /health mac). */
const jobPidDir = () => join(tmpdir(), "phi-jobs");
const gb = (kb: number) => `${(kb / 2 ** 20).toFixed(1)} GB`;

export interface MemoryWatch { stop(): void }
/** Watch one job: `warn(text)` once above the warn cap, `kill(reason)` once above the kill cap. */
export function watchMemory(id: string, o: { pid: () => number | undefined; warn: (text: string) => void; kill: (reason: string) => void; read?: TreeRead; label?: string; session?: string; knobs?: () => JobKnobs; tickMs?: number }): MemoryWatch {
	// Own dir: the system temp dir can hold hundreds of thousands of files, too slow for /health mac to list.
	const dir = jobPidDir(), file = join(dir, `phi-job-${process.pid}-${id}-${Date.now()}.json`);
	const k = { ...JOB_DEFAULTS, ...o.knobs?.() }, read = o.read ?? psTree;
	let pid: number | undefined;
	const found = () => {
		pid = o.pid(); if (!pid) return;
		try { mkdirSync(dir, { recursive: true }); writeFileSync(file, JSON.stringify({ pid, label: o.label ?? id, session: o.session })); } catch { /* /health mac only */ }
	};
	let warned = false, warnedProcs = false, busy = false, over = false;
	const tick = async () => {
		if (busy || over) return;
		busy = true;
		try {
			if (!pid) found();
			const use = pid ? await read(pid) : undefined;
			if (use === undefined || over) return;
			const { kb, procs } = use;
			if (procs > k.maxProcs) {
				over = true; clearInterval(timer);
				o.kill(`killed: ${procs} processes over the ${k.maxProcs} cap (config.json knobs.jobs.maxProcs)`);
			} else if (kb > k.killGB * 2 ** 20) {
				over = true; clearInterval(timer);
				o.kill(`killed: its processes used ${gb(kb)} of memory, above the ${k.killGB} GB cap (config.json knobs.jobs.killGB)`);
			} else if (!warned && kb > k.warnGB * 2 ** 20) {
				warned = true;
				o.warn(`Job ${id} uses ${gb(kb)} of memory, above ${k.warnGB} GB (knobs.jobs.warnGB). It is killed at ${k.killGB} GB. Stop it or let it run.`);
			}
			if (!over && !warnedProcs && procs > k.maxProcs * 0.8) {
				warnedProcs = true;
				o.warn(`Job ${id} runs ${procs} processes, over 80% of the ${k.maxProcs} cap (knobs.jobs.maxProcs). It is killed above ${k.maxProcs}.`);
			}
		} catch { /* not known this time */ } finally { busy = false; }
	};
	const timer = setInterval(quietly(() => { void quiet(tick); }), o.tickMs ?? k.everySeconds * 1000);
	timer.unref?.();
	return { stop: () => { over = true; clearInterval(timer); rmSync(file, { force: true }); } };
}
