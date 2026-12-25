// Work that is too slow for a session's process runs in its own (tools 2026-12-24: a synchronous git, `du` or index read froze
// a session for minutes). The child is detached, so a reload or exit does not cut it short, and it holds a SQLite lock the OS
// frees if it dies, so one runs at a time across sessions.
import { execFileSync, spawn } from "node:child_process";
import { existsSync, readdirSync, realpathSync } from "node:fs";
import { homedir, setPriority } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { kvGet, kvSet, logAdd, phiDbPath } from "../shared/phidb.ts";
import { quietly } from "../shared/stale.ts";

const logProblem = (problem: string) => { logAdd("health", { at: new Date().toISOString(), problem }); };

/** Run `node file ...args` as a detached process, killed after `killMs`. Resolves when it ends; a failure is logged, never thrown. */
export function runChild(o: { what: string; file: string; args: string[]; killMs: number }): Promise<void> {
	return new Promise(resolve => {
		const child = spawn(process.execPath, [o.file, ...o.args], { cwd: dirname(o.file), detached: true, stdio: "ignore" });
		const late = setTimeout(quietly(() => { try { process.kill(-child.pid!, "SIGKILL"); } catch { /* already gone */ } }), o.killMs);
		const end = (problem?: string) => { clearTimeout(late); resolve(); if (problem) logProblem(problem); };
		child.on("error", quietly((e: Error) => end(`${o.what} process did not run: ${e.message}`)));
		child.on("exit", quietly((code: number | null, signal: string | null) => end(code === 0 ? undefined : `${o.what} process ended early (${signal ?? `exit ${code}`})`)));
		late.unref(); child.unref(); // a session may exit; the child goes on
	});
}

/** The one-at-a-time lock `name`, or undefined when another process has it. */
function takeLock(name: string): DatabaseSync | undefined {
	const db = new DatabaseSync(join(dirname(phiDbPath()), `${name}.lock.db`));
	// The short wait matters: with none, workers starting together can refuse each other and nobody runs.
	try { db.exec("PRAGMA busy_timeout=300; BEGIN EXCLUSIVE"); return db; }
	catch (e) { db.close(); if (/locked/.test((e as Error).message)) return undefined; throw e; }
}
/** Whether this process was started as `file` with `flag`. */
const isWorker = (file: string, flag: string) => process.argv[2] === flag && !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(file);

const self = fileURLToPath(import.meta.url), WORKER = "--health-worker";
const DISK_LIMIT_MS = 60_000, INDEX_LIMIT_MS = 5 * 60_000, VIEWS_LIMIT_MS = 8 * 60_000, DISK_EVERY_MS = 6 * 3_600_000, DISK_DIRS = "health-disk-dirs";
type DiskDirs = { at: number; dirs: string[] };

/** The biggest Phi-owned dirs (~/.phi subdirs and sibling phi-* worktrees), largest first, from one `du`; it throws at the limit. */
function biggestDirs(limitMs: number, home = homedir(), top = 4): string[] {
	const dirs = (parent: string, keep: (n: string) => boolean) => existsSync(parent) ? readdirSync(parent).filter(keep).map(n => join(parent, n)) : [];
	const all = [...dirs(join(home, ".phi"), () => true), ...dirs(join(home, "workspace/tools"), n => n.startsWith("phi-"))];
	if (!all.length) return [];
	let text: string;
	try { text = execFileSync("du", ["-sk", ...all], { encoding: "utf8", timeout: limitMs, killSignal: "SIGKILL", stdio: ["ignore", "pipe", "ignore"] }); }
	catch (e) { // du exits 1 when it could not read one entry; the other sizes are good
		const x = e as { status?: number | null; stdout?: string };
		if (typeof x.status !== "number") throw e;
		text = x.stdout ?? "";
	}
	return text.split("\n").map(l => /^(\d+)\t(.+)$/.exec(l)).filter(m => !!m).map(m => ({ p: m[2], kb: Number(m[1]) }))
		.sort((a, b) => b.kb - a.kb).slice(0, top).filter(x => x.kb > 0).map(x => `${x.p.replace(home, "~")} ${(x.kb / 1024 ** 2).toFixed(1)} GB`);
}
/** Folder sizes for the disk alert: measured when the alert starts and then at most every 6 h; none when `du` ran out of time. */
export async function diskHints(started: boolean, o: { now?: number; limitMs?: number } = {}): Promise<string[]> {
	const limitMs = o.limitMs ?? DISK_LIMIT_MS, had = kvGet<DiskDirs | undefined>(DISK_DIRS, undefined);
	if (started || !had || (o.now ?? Date.now()) - had.at >= DISK_EVERY_MS)
		await runChild({ what: "disk sizes", file: self, args: [WORKER, "disk", String(limitMs), String(Date.now())], killMs: limitMs + 10_000 });
	return kvGet<DiskDirs | undefined>(DISK_DIRS, undefined)?.dirs ?? [];
}
/** Bring the agents index (time-store.ts) up to date with the last day's sessions. */
export const indexRun = () => runChild({ what: "session index", file: self, args: [WORKER, "index"], killMs: INDEX_LIMIT_MS });

/** Work out and save the /health views (saved-views.ts). `plain`: without what the Phi app adds. */
export const viewsRun = (plain = false) => runChild({ what: "health views", file: self, args: [WORKER, "views", ...(plain ? ["plain"] : [])], killMs: VIEWS_LIMIT_MS });

const NAMES: Record<string, string> = { disk: "disk sizes", index: "session index", views: "health views" };
const WORK: Record<string, () => unknown> = {
	views: async () => (await import("./saved-views.ts")).collect(process.argv[4] === "plain" ? {} : (await import("./phi-parts.ts")).phiParts()),
	disk: () => {
		const at = Date.now(), had = kvGet<DiskDirs | undefined>(DISK_DIRS, undefined);
		if (had && had.at >= Number(process.argv[5])) return; // another session measured while this one started
		kvSet(DISK_DIRS, { at, dirs: [] }); // an attempt that runs out of time is not repeated every tick
		kvSet(DISK_DIRS, { at, dirs: biggestDirs(Number(process.argv[4])) });
	},
	index: async () => (await import("./time-store.ts")).indexAll(undefined, Date.now() - 86_400_000),
};
async function worker(name: string) {
	const lock = takeLock(`health-${name}`);
	if (!lock) return;
	setPriority(10); // `du` inherits it
	try { await WORK[name](); }
	catch (e) { logProblem(`${NAMES[name]} failed: ${(e as { code?: string }).code === "ETIMEDOUT" ? "stopped at the time limit" : String((e as Error).message ?? e).split("\n")[0]}`); }
	finally { lock.close(); }
}
// No top-level await: the Phi host loads the health plugin with require(). A failure ends the process with 1, which runChild logs.
if (isWorker(self, WORKER)) void worker(process.argv[3]).catch(() => { process.exitCode = 1; });
