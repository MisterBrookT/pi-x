// tools 2026-12-26: a job's output and result lived only in Pi's memory, so a crash lost both. Now a job writes them itself, to
// ~/.pix/jobs/<session id>/<job>/ (folder 0700: a log can hold secrets), and the next Pi of the session reads them:
//   job.json  what was started (written before the start)      pid   the shell's pid and start time (before the command runs)
//   log       stdout and stderr, cut to its end above LOG_MAX   exit  the exit code (by rename, so never half a file)
//   ended     why it was ended from outside: "stopped" (on purpose: never told), "timeout", or the limit it was over
//   owner     the Pi that follows it                            told  the session file has its result
import { execFileSync, spawn } from "node:child_process";
import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { getShellConfig, type BashOperations } from "@earendil-works/pi-coding-agent";
import { quietly } from "../shared/host-services.ts";
import { locked } from "../shared/index-db.ts";
import { writable } from "../shared/phidb.ts";

const LOG_MAX = 64 * 2 ** 20, LOG_KEEP = 2 ** 20, FOLLOW_MS = 200, START_MS = 10_000, ALIVE_MS = 5000;
/** `session` and `file`: the session's name and file, for the one who finds the job when the session never comes back (left.ts). */
export interface DiskJob { id: string; command: string; cwd: string; started: number; timeout?: number; session?: string; file?: string }
export type DiskState = { is: "running" } | { is: "ended"; code: number } | { is: "stopped"; why: string } | { is: "lost" };

export const jobsRoot = () => join(process.env.PIX_HOME || join(homedir(), ".pix"), "jobs");
/** The id a result carries and the job's processes are marked with. */
export const folderId = (dir: string) => `${basename(dirname(dir))}/${basename(dir)}`;
const text = (file: string) => { try { return readFileSync(file, "utf8"); } catch { return undefined; } };
const put = (file: string, value: string) => { writeFileSync(`${file}.new`, value, { mode: 0o600 }); renameSync(`${file}.new`, file); };
const ps = (...args: string[]) => { try { return execFileSync("ps", args, { encoding: "utf8", env: { ...process.env, LC_ALL: "C", TZ: "UTC" }, stdio: ["ignore", "pipe", "ignore"], maxBuffer: 2 ** 24 }).trim(); } catch { return ""; } };
/** When a process started (ms, whole seconds), in UTC so that a trip to another time zone changes nothing. */
const born = (pid: number) => Date.parse(`${ps("-o", "lstart=", "-p", String(pid))} UTC`);

export function readJob(dir: string): DiskJob | undefined { try { return JSON.parse(readFileSync(join(dir, "job.json"), "utf8")); } catch { return undefined; } }
export const sessionJobs = (session: string, root = jobsRoot()): string[] => { try { return readdirSync(join(root, session)).map(n => join(root, session, n)).filter(d => existsSync(join(d, "job.json"))); } catch { return []; } };

function shellOf(dir: string): { pid: number; alive: boolean } | undefined {
	const [, pid, at] = /^(\d+) (.+)\n$/.exec(text(join(dir, "pid")) ?? "") ?? [];
	if (!pid) return undefined;
	return { pid: Number(pid), alive: Math.abs(born(Number(pid)) - Date.parse(`${at} UTC`)) <= 1000 };
}

/** Why a job was ended from outside, if it was. */
export const endedBy = (dir: string) => text(join(dir, "ended"));
export function stateOf(dir: string, now = Date.now()): DiskState {
	const end = (): DiskState | undefined => {
		const why = endedBy(dir); if (why !== undefined) return { is: "stopped", why };
		const code = text(join(dir, "exit")); return code === undefined ? undefined : { is: "ended", code: Number(code) };
	};
	const first = end(); if (first) return first;
	const shell = shellOf(dir);
	if (shell ? shell.alive : now - (readJob(dir)?.started ?? 0) < START_MS) return { is: "running" };
	return end() ?? { is: "lost" }; // it may have ended between the two looks
}

/** The job's process group. `ours`: its shell still lives, or a process left in it carries exactly this job's mark. */
function group(dir: string): { pid: number; ours: boolean; pids: number[] } | undefined {
	const shell = shellOf(dir); if (!shell) return undefined;
	const pids = ps("-A", "-o", "pid=,pgid=").split("\n").map(l => l.trim().split(/\s+/).map(Number)).filter(([, g]) => g === shell.pid).map(([p]) => p!);
	const mark = `PIX_JOB=${folderId(dir)}`, marked = (pid: number) => process.platform === "darwin"
		? ps("-E", "-ww", "-o", "command=", "-p", String(pid)).split(/\s+/).includes(mark)
		: (text(`/proc/${pid}/environ`) ?? "").split("\0").includes(mark);
	return { pid: shell.pid, ours: shell.alive || pids.some(marked), pids };
}

/** End the job's whole group, only when it is surely the job's. Returns the pids left alone. `why` is kept, so no one reports it as lost. */
export function stopJob(dir: string, why = "stopped"): number[] {
	const g = group(dir);
	if (endedBy(dir) === undefined) put(join(dir, "ended"), why);
	if (!g?.pids.length) return [];
	if (!g.ours) return g.pids;
	// As Pi does (utils/shell.ts killProcessTree): stop the group first, so `a; b` does not start b while a is being killed.
	for (const s of ["SIGSTOP", "SIGKILL"] as const) try { process.kill(-g.pid, s); } catch { /* already gone */ }
	return [];
}

// The job's own shell: names itself, runs the command with its output in the log, and leaves the exit code.
const RUN = `d=$1; shift
printf '%s %s\\n' "$$" "$(LC_ALL=C TZ=UTC ps -o lstart= -p $$)" > "$d/pid.new" && mv "$d/pid.new" "$d/pid" || exit 1
( while sleep 5 && kill -0 $$; do s=$(wc -c < "$d/log"); if [ "$s" -gt ${LOG_MAX} ]; then tail -c ${LOG_KEEP} "$d/log" > "$d/log.end"; : > "$d/log"; echo "[the log was over ${LOG_MAX / 2 ** 20} MB; this is its end]" >> "$d/log"; cat "$d/log.end" >> "$d/log"; rm "$d/log.end"; fi; done ) 2>/dev/null & w=$!
"$@" >> "$d/log" 2>&1
c=$?; kill $w
echo $c > "$d/exit.new" && mv "$d/exit.new" "$d/exit"`;

export function startJob(dir: string, job: DiskJob, env: NodeJS.ProcessEnv = process.env): void {
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	writeFileSync(join(dir, "log"), "", { mode: 0o600 }); put(join(dir, "job.json"), JSON.stringify(job));
	const { shell, args } = getShellConfig();
	const child = spawn("/bin/bash", ["-c", RUN, "job", dir, shell, ...args, job.command], { cwd: job.cwd, detached: true, stdio: "ignore", env: { ...env, PIX_JOB: folderId(dir) } });
	child.on("error", quietly((e: Error) => { writeFileSync(join(dir, "log"), `cannot start in ${job.cwd}: ${e.message}\n`); put(join(dir, "exit"), "127\n"); }));
	child.unref();
}

/** Reads what was added to the log since the last call. */
function tail(dir: string, onData: (d: Buffer) => void) {
	const fd = openSync(join(dir, "log"), "r"), buf = Buffer.alloc(65536); let at = 0;
	return {
		read() {
			if (fstatSync(fd).size < at) at = 0; // it was cut
			for (let n; (n = readSync(fd, buf, 0, buf.length, at)) > 0;) { at += n; onData(Buffer.from(buf.subarray(0, n))); }
		},
		close: () => closeSync(fd),
	};
}

/** The state, asked cheaply: its files are two stats; whether its shell still lives costs a `ps`, so that is asked every ALIVE_MS. */
function watchState(dir: string): () => DiskState {
	let asked = 0;
	return () => {
		if (Date.now() - asked <= ALIVE_MS && !["exit", "ended"].some(f => existsSync(join(dir, f)))) return { is: "running" };
		asked = Date.now(); return stateOf(dir);
	};
}

/** Give the log to `onData` as it grows, until the job ended. One stopped by `signal` or over its time throws, as Pi's own shell does
 *  ("aborted", "timeout:<s>"); a lost one says so in its output and has no exit code. The time counts from the job's start, whoever follows it. */
export async function followJob(dir: string, o: { onData: (d: Buffer) => void; signal?: AbortSignal | undefined }): Promise<{ exitCode: number | null }> {
	const job = readJob(dir), log = tail(dir, o.onData), end = job?.timeout ? job.started + job.timeout * 1000 : Infinity;
	const state = watchState(dir); let wake = () => {};
	const stopped = (why: string) => new Error(why === "timeout" ? `timeout:${job?.timeout}` : "aborted"), onAbort = () => wake();
	o.signal?.addEventListener("abort", onAbort);
	try {
		for (let wait = 10; ; wait = Math.min(FOLLOW_MS, wait * 2)) {
			if (o.signal?.aborted) { stopJob(dir, typeof o.signal.reason === "string" ? o.signal.reason : "stopped"); throw stopped(""); }
			const s = state();
			log.read();
			if (s.is === "stopped") throw stopped(s.why);
			if (s.is === "lost") o.onData(Buffer.from("\n[lost: the job is gone and left no exit code]\n"));
			if (s.is !== "running") return { exitCode: s.is === "ended" ? s.code : null };
			if (Date.now() > end) { stopJob(dir, "timeout"); log.read(); throw stopped("timeout"); }
			await new Promise<void>(done => { const t = setTimeout(quietly(done), wait); wake = () => { clearTimeout(t); done(); }; });
		}
	} finally { log.close(); o.signal?.removeEventListener("abort", onAbort); }
}

/** The pid of the living Pi that follows a job, if any. */
export function ownerOf(dir: string): number | undefined {
	const [, pid, at] = /^(\d+) (\d+)$/.exec(text(join(dir, "owner")) ?? "") ?? [];
	return pid && Math.abs(born(Number(pid)) - Number(at)) <= 1000 ? Number(pid) : undefined;
}
/** One Pi follows a job: true when this process may. A dead owner's job is free; two that ask at once get one yes (phi.db lock). */
export function claimJob(dir: string): boolean {
	return locked(writable(), () => {
		const pid = ownerOf(dir); if (pid && pid !== process.pid) return false;
		put(join(dir, "owner"), `${process.pid} ${bornMe ??= born(process.pid)}`);
		return true;
	});
}
let bornMe: number | undefined;
export const markTold = (dir: string) => put(join(dir, "told"), "");
export const isTold = (dir: string) => existsSync(join(dir, "told"));

/** Pi's bash tool formats the output; the command runs on disk. `taken` = a job found again: it is only followed. */
export const diskOperations = (dir: string, job: Omit<DiskJob, "command" | "cwd" | "timeout" | "started">, taken = false): BashOperations => ({
	exec: (command, cwd, { onData, signal, timeout, env }) => {
		if (!taken) { startJob(dir, { ...job, started: Date.now(), command, cwd, ...(timeout ? { timeout } : {}) }, env); claimJob(dir); }
		return followJob(dir, { onData, signal });
	},
});
