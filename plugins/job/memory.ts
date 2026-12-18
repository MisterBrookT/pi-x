// brook 12-18: a memory guard on `job`. A job's process tree (its shell and every descendant) above knobs.jobs.warnGB
// warns its session once; above knobs.jobs.killGB it is killed and its end message says why. The shell writes its pid
// ($$) to a file through Pi's bash commandPrefix, so the guard never wraps or replaces the command itself.
import { execFile } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readConfig } from "../core/config.ts";
import { quietly } from "../core/stale.ts";
import { JOB_DEFAULTS, type JobKnobs } from "./config.ts";

/** Resident memory (KB) of `pid` and all its descendants, or undefined when it can't be read. */
export type TreeKb = (pid: number) => Promise<number | undefined>;
export const psTreeKb: TreeKb = (pid) => new Promise(done => execFile("ps", ["-A", "-o", "pid=,ppid=,rss="], { timeout: 5000 }, quietly((e, out) => {
	if (e) return done(undefined);
	const kids = new Map<number, number[]>(), rss = new Map<number, number>();
	for (const line of String(out).split("\n")) {
		const [p, pp, r] = line.trim().split(/\s+/).map(Number);
		if (!p) continue;
		rss.set(p, r ?? 0);
		kids.set(pp!, [...kids.get(pp!) ?? [], p]);
	}
	if (!rss.has(pid)) return done(undefined);
	let kb = 0;
	for (const todo = [pid]; todo.length;) { const p = todo.pop()!; kb += rss.get(p) ?? 0; todo.push(...kids.get(p) ?? []); }
	done(kb);
})));

const knobs = (): JobKnobs => { try { return (readConfig().knobs as unknown as { jobs?: JobKnobs }).jobs ?? JOB_DEFAULTS; } catch { return JOB_DEFAULTS; } };
const gb = (kb: number) => `${(kb / 2 ** 20).toFixed(1)} GB`;

export interface MemoryWatch {
	/** The Pi bash commandPrefix that records the job shell's pid. */
	prefix: string;
	stop(): void;
}
/** Watch one job: `warn(text)` once above the warn cap, `kill(reason)` once above the kill cap. */
export function watchMemory(id: string, o: { warn: (text: string) => void; kill: (reason: string) => void; read?: TreeKb; knobs?: () => JobKnobs; tickMs?: number }): MemoryWatch {
	const file = join(tmpdir(), `phi-job-${process.pid}-${id}-${Date.now()}.pid`);
	const k = (o.knobs ?? knobs)(), read = o.read ?? psTreeKb;
	let warned = false, busy = false, over = false;
	const tick = async () => {
		if (busy || over) return;
		busy = true;
		try {
			const pid = Number(readFileSync(file, "utf8"));
			const kb = pid ? await read(pid) : undefined;
			if (kb === undefined || over) return;
			if (kb > k.killGB * 2 ** 20) {
				over = true; clearInterval(timer);
				o.kill(`killed: its processes used ${gb(kb)} of memory, above the ${k.killGB} GB cap (config.json knobs.jobs.killGB)`);
			} else if (!warned && kb > k.warnGB * 2 ** 20) {
				warned = true;
				o.warn(`Job ${id} uses ${gb(kb)} of memory, above ${k.warnGB} GB (knobs.jobs.warnGB). It is killed at ${k.killGB} GB. Stop it or let it run.`);
			}
		} catch { /* no pid yet */ } finally { busy = false; }
	};
	const timer = setInterval(quietly(() => { tick().catch(() => undefined); }), o.tickMs ?? k.everySeconds * 1000);
	timer.unref?.();
	return { prefix: `printf '%s' $$ > '${file}'`, stop: () => { clearInterval(timer); rmSync(file, { force: true }); } };
}
