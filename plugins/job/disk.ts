// tools 2026-12-26: a job's output and result lived only in Pi's memory, so a crash lost both. Now a job writes them itself, to
// ~/.pix/jobs/<session id>/<job>/ (folder 0700: a log can hold secrets), and the next Pi of the session reads them:
//   job.json  what was asked for; `began` once it was started    pid   the shell's pid and start time (before the command runs)
//   log       stdout and stderr, cut to its end above LOG_MAX   exit  the exit code (by rename, so never half a file)
//   ended     why it was ended from outside: "stopped" (on purpose: never told), "timeout", or the limit it was over
//   left      pids of its group that run on, because they are not surely its own or could not be asked about
//   owner     the Pi that follows it                            told  the session file has its result
// Beside the jobs of a session, `restart` is a note from whoever ends its Pi to start it again: its jobs go on (keepsJobs).
import { execFileSync, spawn } from "node:child_process";
import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { getShellConfig, type BashOperations } from "@earendil-works/pi-coding-agent";
import { quietly } from "../shared/host-services.ts";
import { pixHome } from "../shared/phi-home.ts";
import { locked } from "../shared/index-db.ts";
import { writable } from "../shared/phidb.ts";

const LOG_MAX = 64 * 2 ** 20, LOG_KEEP = 2 ** 20, FOLLOW_MS = 200, START_MS = 10_000, EARLY_MS = 3000, ALIVE_MS = 5000, STOP_TRIES = 25;
/** `session` and `file`: the session's name and file, for the one who finds the job when the session never comes back (left.ts). */
export interface DiskJob { id: string; command: string; cwd: string; started: number; began?: number; timeout?: number; session?: string; file?: string }
export type DiskState = { is: "waiting" } | { is: "running" } | { is: "ended"; code: number } | { is: "stopped"; why: string } | { is: "lost" };

export const jobsRoot = () => join(pixHome(), "jobs");
/** The id a result carries and the job's processes are marked with. */
export const folderId = (dir: string) => `${basename(dirname(dir))}/${basename(dir)}`;
const text = (file: string) => { try { return readFileSync(file, "utf8"); } catch { return undefined; } };
const put = (file: string, value: string) => { writeFileSync(`${file}.new`, value, { mode: 0o600 }); renameSync(`${file}.new`, file); };
/** What `ps` prints: "" = no such process, undefined = it could not run or answer, so nothing is known. */
function ps(...args: string[]): string | undefined {
	try { return execFileSync("ps", args, { encoding: "utf8", env: { ...process.env, LC_ALL: "C", TZ: "UTC" }, stdio: ["ignore", "pipe", "ignore"], maxBuffer: 2 ** 24, timeout: 5000 }).trim(); }
	catch (e) { return (e as { status?: number | null }).status === 1 ? "" : undefined; }
}
/** When `pid` started (ms), as `ps` says it; an update's restart in place keeps it, unlike Node's own clock. undefined = no such process, or not known. */
const bornAt = (pid: number): number | undefined => { const at = ps("-o", "lstart=", "-p", String(pid)); return at ? Date.parse(`${at} UTC`) : undefined; };
/** Is `pid` still the process that started between `from` and `to` (ms)? undefined = not known, ask again. In UTC, so a trip to another time zone changes nothing. */
function lives(pid: number, from: number, to: number): boolean | undefined {
	try { process.kill(pid, 0); } catch (e) { if ((e as NodeJS.ErrnoException).code === "ESRCH") return false; }
	const at = ps("-o", "lstart=", "-p", String(pid)); if (at === undefined) return undefined;
	const born = Date.parse(`${at} UTC`); return born >= from && born <= to;
}

export function readJob(dir: string): DiskJob | undefined { try { return JSON.parse(readFileSync(join(dir, "job.json"), "utf8")); } catch { return undefined; } }
export const sessionJobs = (session: string, root = jobsRoot()): string[] => { try { return readdirSync(join(root, session)).map(n => join(root, session, n)).filter(d => existsSync(join(d, "job.json"))); } catch { return []; } };

/** `alive` undefined = not known. */
function shellOf(dir: string): { pid: number; alive: boolean | undefined } | undefined {
	const [, id, at] = /^(\d+) (.*)\n$/.exec(text(join(dir, "pid")) ?? "") ?? [], pid = Number(id);
	if (!pid) return undefined;
	// Its own `ps` may have failed: then it is the process that started when the job did. `ps` cuts the start to a whole second, and on Linux it can be another second off.
	const born = at ? Date.parse(`${at} UTC`) : undefined, began = readJob(dir)?.began ?? 0;
	return { pid, alive: born === undefined ? lives(pid, began - EARLY_MS, began + START_MS) : lives(pid, born - 1000, born + 1000) };
}

/** Why a job was ended from outside, if it was. */
export const endedBy = (dir: string) => text(join(dir, "ended"));
export function stateOf(dir: string, now = Date.now()): DiskState {
	const end = (): DiskState | undefined => {
		const why = endedBy(dir); if (why !== undefined) return { is: "stopped", why };
		const code = text(join(dir, "exit")); return code === undefined ? undefined : { is: "ended", code: Number(code) };
	};
	const first = end(); if (first) return first;
	const began = readJob(dir)?.began; if (!began) return { is: "waiting" };
	const shell = shellOf(dir);
	if (shell ? shell.alive !== false : now - began < START_MS) return { is: "running" }; // not known = still running, asked again
	return end() ?? { is: "lost" }; // it may have ended between the two looks
}

/** Keep why a job was ended from outside, so no one reports it as lost. */
export const noteEnd = (dir: string, why: string) => { if (endedBy(dir) === undefined) put(join(dir, "ended"), why); };

/** The pids left in the job's process group, and whether it is surely the job's: its shell still lives, or a process left in it carries
 *  exactly this job's mark. undefined = not known. */
function group(dir: string): { pid: number; ours: boolean; pids: number[] } | undefined {
	const shell = shellOf(dir); if (!shell) return { pid: 0, ours: false, pids: [] };
	const all = ps("-A", "-o", "pid=,pgid="); if (all === undefined || shell.alive === undefined) return undefined;
	const pids = all.split("\n").map(l => l.trim().split(/\s+/).map(Number)).filter(([, g]) => g === shell.pid).map(([p]) => p!);
	const mark = `PIX_JOB=${folderId(dir)}`, marked = (pid: number) => process.platform === "darwin"
		? (ps("-E", "-ww", "-o", "command=", "-p", String(pid)) ?? "").split(/\s+/).includes(mark)
		: (text(`/proc/${pid}/environ`) ?? "").split("\0").includes(mark);
	return { pid: shell.pid, ours: shell.alive || pids.some(marked), pids };
}

/** End the job's whole group, only when it is surely the job's. Returns the pids left alone; undefined = not known, nothing was done, try again. */
export function stopJob(dir: string, why = "stopped"): number[] | undefined {
	const g = group(dir); if (!g) return undefined;
	noteEnd(dir, why);
	if (!g.pids.length) return [];
	if (!g.ours) return g.pids;
	// As Pi does (utils/shell.ts killProcessTree): stop the group first, so `a; b` does not start b while a is being killed.
	for (const s of ["SIGSTOP", "SIGKILL"] as const) try { process.kill(-g.pid, s); } catch { /* already gone */ }
	return [];
}

/** Parts of a job that were not stopped, in words; undefined = none. */
export const leftText = (dir: string): string | undefined => { const pids = text(join(dir, "left")); return pids ? `Not stopped, may still run: pid ${pids}` : undefined; };
const noteLeft = (dir: string, pids: number[] | undefined) => {
	const left = pids ?? [shellOf(dir)?.pid ?? 0].filter(Boolean); // undefined = ps never answered
	if (left.length) put(join(dir, "left"), left.join(", "));
};

// The job's own shell: names itself, runs the command with its output in the log, and leaves the exit code.
const RUN = `d=$1; shift
printf '%s %s\\n' "$$" "$(LC_ALL=C TZ=UTC ps -o lstart= -p $$)" > "$d/pid.new" && mv "$d/pid.new" "$d/pid" || exit 1
( while sleep 5 && kill -0 $$; do s=$(wc -c < "$d/log"); if [ "$s" -gt ${LOG_MAX} ]; then tail -c ${LOG_KEEP} "$d/log" > "$d/log.end"; : > "$d/log"; echo "[the log was over ${LOG_MAX / 2 ** 20} MB; this is its end]" >> "$d/log"; cat "$d/log.end" >> "$d/log"; rm "$d/log.end"; fi; done ) 2>/dev/null & w=$!
"$@" >> "$d/log" 2>&1
c=$?; kill $w
echo $c > "$d/exit.new" && mv "$d/exit.new" "$d/exit"`;

// Started by a shell that ends at once, in a group of its own (set -m): so the system clears it away when it ends. As Pi's own child it would
// stay as a zombie after an update in place (same pid, but the new Node does not know it), look alive, and hold its heavy slot.
const APART = `set -m; "$@" < /dev/null > /dev/null 2>&1 &`;

/** On disk before anything runs, so a job that waits for a heavy slot is not forgotten when Pi dies. */
export function prepareJob(dir: string, job: DiskJob): void {
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	writeFileSync(join(dir, "log"), "", { mode: 0o600 }); put(join(dir, "job.json"), JSON.stringify(job));
	claimJob(dir);
}
export function startJob(dir: string, job: DiskJob, env: NodeJS.ProcessEnv = process.env): void {
	prepareJob(dir, { ...job, began: Date.now() });
	const { shell, args } = getShellConfig();
	const child = spawn("/bin/bash", ["-c", APART, "job", "/bin/bash", "-c", RUN, "job", dir, shell, ...args, job.command], { cwd: job.cwd, detached: true, stdio: "ignore", env: { ...env, PIX_JOB: folderId(dir) } });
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

/** Why the follower should end the job now, if it should: its `signal`, or its time is up (counted from its start, whoever follows it). */
function endNow(job: DiskJob | undefined, signal: AbortSignal | undefined): string | undefined {
	if (signal?.aborted) return typeof signal.reason === "string" ? signal.reason : "stopped";
	return job?.timeout && Date.now() > (job.began ?? job.started) + job.timeout * 1000 ? "timeout" : undefined;
}

/** Give the log to `onData` as it grows, until the job ended. One stopped by `signal` or over its time throws, as Pi's own shell does
 *  ("aborted", "timeout:<s>"); a lost one says so in its output and has no exit code. The time counts from the job's start, whoever follows it. */
export async function followJob(dir: string, o: { onData: (d: Buffer) => void; signal?: AbortSignal | undefined }): Promise<{ exitCode: number | null }> {
	const job = readJob(dir), log = tail(dir, o.onData);
	const state = watchState(dir); let wake = () => {}, tries = 0;
	const stopped = (why: string) => new Error(why === "timeout" ? `timeout:${job?.timeout}` : "aborted"), onAbort = () => wake();
	o.signal?.addEventListener("abort", onAbort);
	try {
		for (let wait = 10; ; wait = Math.min(FOLLOW_MS, wait * 2)) {
			const why = endNow(job, o.signal);
			const left = why ? stopJob(dir, why) : undefined;
			if (why && (left || ++tries > STOP_TRIES)) { noteLeft(dir, left); noteEnd(dir, why); log.read(); throw stopped(why); }
			const s = state();
			log.read();
			if (s.is === "stopped") throw stopped(s.why);
			if (s.is === "ended") return { exitCode: s.code };
			if (s.is === "lost") { noteLeft(dir, group(dir)?.pids ?? []); o.onData(Buffer.from("\n[lost: the job is gone and left no exit code]\n")); return { exitCode: null }; }
			await new Promise<void>(done => { const t = setTimeout(quietly(done), wait); wake = () => { clearTimeout(t); done(); }; });
		}
	} finally { log.close(); o.signal?.removeEventListener("abort", onAbort); }
}

const ownerPid = (dir: string) => { const [, pid, at] = /^(\d+) (\d+)$/.exec(text(join(dir, "owner")) ?? "") ?? []; return pid ? { pid: Number(pid), alive: lives(Number(pid), Number(at) - 2000, Number(at) + 2000) } : undefined; };
/** The pid of the Pi that follows a job, unless it is surely gone. */
export const ownerOf = (dir: string): number | undefined => { const o = ownerPid(dir); return o && o.alive !== false ? o.pid : undefined; };
let myStart: number | undefined;
/** One Pi follows a job: true when this process may; undefined = not known whether the last one lives, ask again. Two that ask at once get one yes (phi.db lock). */
export function claimJob(dir: string): boolean | undefined {
	return locked(writable(), () => {
		const o = ownerPid(dir); if (o && o.pid !== process.pid && o.alive !== false) return o.alive === undefined ? undefined : false;
		myStart ??= bornAt(process.pid);
		put(join(dir, "owner"), `${process.pid} ${myStart ?? Math.round(performance.timeOrigin)}`);
		return true;
	});
}
/** The pid of a job's shell once it runs and is surely the job's. */
export const shellPid = (dir: string): number | undefined => { const s = shellOf(dir); return s?.alive ? s.pid : undefined; };

const NOTE_MS = 60_000;
/** Say that `pid`, this session's Pi, is about to be ended only to start again, so it leaves its jobs running. The note counts for one minute and for that process only. */
export function noteRestart(session: string, pid: number, root = jobsRoot()): void {
	const dir = join(root, session), born = bornAt(pid); if (!born || !existsSync(dir)) return; // no jobs, nothing to keep
	put(join(dir, "restart"), `${pid} ${born} ${Date.now()}`);
}
/** Does this Pi come back after it quits? Then its jobs go on; else they stop with it. */
export function keepsJobs(session: string, root = jobsRoot()): boolean {
	if (process.env.PHI_RESTARTING === "1") return true;
	const [pid, born, at] = (text(join(root, session, "restart")) ?? "").split(" ").map(Number);
	return pid === process.pid && Date.now() - at! < NOTE_MS && bornAt(pid) === born;
}
export const markTold = (dir: string) => put(join(dir, "told"), "");
export const isTold = (dir: string) => existsSync(join(dir, "told"));

/** Pi's bash tool formats the output; the command runs on disk. `taken` = a job found again: it is only followed. */
export const diskOperations = (dir: string, job: DiskJob, taken = false): BashOperations => ({
	exec: (_command, cwd, { onData, signal, env }) => {
		if (!taken) startJob(dir, { ...job, cwd }, env);
		return followJob(dir, { onData, signal });
	},
});
