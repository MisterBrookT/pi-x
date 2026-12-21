// Machine resource checks for the health runner: memory (pressure, a fast-growing process, fast swap growth) and free disk (with hysteresis).
// hub 12-14: swap used alone is not a trigger; on a 16 GB Mac it sits at 5-10 GB for days with half the memory free.
// Readers are injected so tests use fakes; the state lives in phi.db kv.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, statfsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const GB = 1024 ** 3;
const MIN = 60_000;
const PRESSURE_WARN = 2; // kern.memorystatus_vm_pressure_level: 1 normal, 2 warn, 4 critical
export const PRESSURE_CRITICAL = 4;
const RUN_MINUTES = 10; // the health runner's interval (runner.ts healthRun, ~9-10 min)
export const WARN_SAMPLES = Math.ceil(15 / RUN_MINUTES); // warn pressure held >= ~15 min
const PROC_GROWTH_BYTES = 3 * GB; // one process growing this much RSS...
const PROC_WINDOW_MS = 12 * MIN; // ...within ~10 min (one runner interval plus slack)
const SWAP_GROWTH_BYTES = 4 * GB; // swap growing this much...
const SWAP_WINDOW_MS = 32 * MIN; // ...within ~30 min
const TOP_PROCS = 10; // processes kept per sample
export const MEMORY_SAMPLES = 3; // good runner samples in a row to close the alert
export const DISK_MIN_FREE_BYTES = 15 * GB;
export const DISK_MARGIN_BYTES = 2 * GB; // the alert closes only above min + margin
const DISK_VOLUME = "/System/Volumes/Data";
// Where the last memory sample window and the disk alert state live. The Phi health runner keeps them in phi.db kv
// (runner.ts passes state/save); without it they stay in memory for this process.
let memoryState: MemoryState | undefined, diskAlert = false;

export type Proc = { pid: number; rss: number; comm: string };
export type MemorySample = { at: number; pressure: number; swapUsed: number; procs: Proc[] };
type Past = { at: number; swap: number; procs: Proc[] };
export type MemoryState = { warn: number; good: number; alert: boolean; history: Past[] };
const gb = (b: number) => (b / GB).toFixed(1);

/** What is wrong now, given this sample, the warn streak (including this sample) and the recent history. Empty = fine. */
function memoryProblem(s: MemorySample, warn: number, history: Past[]): string {
	const parts: string[] = [];
	if (s.pressure >= PRESSURE_CRITICAL) parts.push("memory pressure critical");
	// The text stays the same while the state does (hub 12-14: a counter in it re-sent the alert every run, 11 times).
	else if (s.pressure >= PRESSURE_WARN && warn >= WARN_SAMPLES) parts.push(`memory pressure warn for over ~${WARN_SAMPLES * RUN_MINUTES} min`);
	const recent = history.filter(h => s.at - h.at <= PROC_WINDOW_MS);
	const grown = s.procs.map(p => {
		const before = recent.map(h => h.procs.find(q => q.pid === p.pid && q.comm === p.comm)?.rss).filter((r): r is number => r !== undefined);
		return { p, growth: before.length ? p.rss - Math.min(...before) : 0 };
	}).filter(x => x.growth > PROC_GROWTH_BYTES).sort((a, b) => b.growth - a.growth);
	for (const { p, growth } of grown) parts.push(`pid ${p.pid} ${p.comm} at ${gb(p.rss)} GB RSS, +${gb(growth)} GB in ~${RUN_MINUTES} min`);
	const swaps = history.filter(h => s.at - h.at <= SWAP_WINDOW_MS).map(h => h.swap);
	if (swaps.length && s.swapUsed - Math.min(...swaps) > SWAP_GROWTH_BYTES) parts.push(`swap grew +${gb(s.swapUsed - Math.min(...swaps))} GB to ${gb(s.swapUsed)} GB in ~30 min`);
	return parts.join(", ");
}

/** One sample per runner run. Opens at once when memoryProblem names something (each trigger is already sustained or
 * windowed); closes after MEMORY_SAMPLES good samples in a row. Keeps the last ~30 min of swap and top-process RSS. */
export function checkMemory(o: { read: () => MemorySample; state?: () => MemoryState | undefined; save?: (s: MemoryState) => void }) {
	const raw = (o.state ?? (() => memoryState))();
	const prev: MemoryState = { warn: 0, good: 0, alert: false, ...raw, history: Array.isArray(raw?.history) ? raw.history : [] };
	const s = o.read();
	const warn = s.pressure >= PRESSURE_WARN ? prev.warn + 1 : 0;
	const problem = memoryProblem(s, warn, prev.history);
	const history = [...prev.history.filter(h => s.at - h.at <= SWAP_WINDOW_MS), { at: s.at, swap: s.swapUsed, procs: [...s.procs].sort((a, b) => b.rss - a.rss).slice(0, TOP_PROCS) }];
	const next: MemoryState = problem
		? { warn, good: 0, alert: true, history }
		: { warn, good: prev.good + 1, alert: prev.alert && prev.good + 1 < MEMORY_SAMPLES, history };
	(o.save ?? (st => { memoryState = st; }))(next);
	if (!next.alert) return {};
	return { fail: problem ? `memory: ${problem}; close heavy apps or sessions` : "memory: recovering" };
}

/** Free space on the data volume; opens below DISK_MIN_FREE_BYTES, closes above it plus DISK_MARGIN_BYTES. */
export function checkDisk(o: { freeBytes: () => number; hints?: () => string[]; swapBytes?: () => number; alerting?: () => boolean; save?: (a: boolean) => void }) {
	const free = o.freeBytes(), was = (o.alerting ?? (() => diskAlert))();
	const alert = free < DISK_MIN_FREE_BYTES || (was && free < DISK_MIN_FREE_BYTES + DISK_MARGIN_BYTES);
	(o.save ?? (a => { diskAlert = a; }))(alert);
	if (!alert) return {};
	const hints = (o.hints ?? (() => []))();
	let swap = 0; try { swap = (o.swapBytes ?? (() => 0))(); } catch { /* a hint only */ }
	return { fail: `disk: ${gb(free)} GB free on the data volume (alert below ${gb(DISK_MIN_FREE_BYTES)} GB); biggest Phi dirs: ${hints.length ? hints.join(", ") : "none found"}${swap ? `; swap files take ${gb(swap)} GB (they shrink after a restart)` : ""}` };
}

const sysctl = (name: string) => execFileSync("sysctl", ["-n", name], { encoding: "utf8" }).trim();
const UNIT: Record<string, number> = { K: 1024, M: 1024 ** 2, G: GB };
export function parseSwap(text: string): { used: number; total: number } {
	const v = (k: string) => { const m = text.match(new RegExp(`${k} = ([\\d.]+)([KMG])`)); if (!m) throw new Error(`cannot read ${k} from vm.swapusage: ${text}`); return Number(m[1]) * UNIT[m[2]]; };
	return { used: v("used"), total: v("total") };
}
/** `ps -axo pid=,rss=,comm=` lines (RSS in KB) -> processes. */
export function parsePs(text: string): Proc[] {
	return text.split("\n").map(l => l.trim().match(/^(\d+)\s+(\d+)\s+(.+)$/)).filter(m => !!m)
		.map(m => ({ pid: Number(m![1]), rss: Number(m![2]) * 1024, comm: m![3].replace(/^.*\//, "") }));
}
export const readMemory = (): MemorySample => ({
	at: Date.now(),
	pressure: Number(sysctl("kern.memorystatus_vm_pressure_level")),
	swapUsed: parseSwap(sysctl("vm.swapusage")).used,
	procs: parsePs(execFileSync("ps", ["-axo", "pid=,rss=,comm="], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 })),
});
/** Swap files on disk (vm.swapusage total = the sum of /System/Volumes/VM/swapfile*). */
export const readSwapBytes = (): number => parseSwap(sysctl("vm.swapusage")).total;
export const readFreeBytes = (): number => { const s = statfsSync(DISK_VOLUME); return s.bavail * s.bsize; };

const duKb = (p: string) => Number(execFileSync("du", ["-sk", p], { encoding: "utf8", timeout: 60_000 }).split("\t")[0]) * 1024;
/** The biggest Phi-owned dirs: ~/.phi subdirs and sibling phi-* worktrees, largest first. */
export function phiDirHints(home = homedir(), top = 4, size: (p: string) => number = duKb): string[] {
	const dirs = (parent: string, keep: (n: string) => boolean) => existsSync(parent) ? readdirSync(parent).filter(keep).map(n => join(parent, n)) : [];
	const all = [...dirs(join(home, ".phi"), () => true), ...dirs(join(home, "workspace/tools"), n => n.startsWith("phi-"))];
	return all.map(p => { try { return { p, b: size(p) }; } catch { return { p, b: 0 }; } }).sort((a, b) => b.b - a.b).slice(0, top).filter(x => x.b > 0)
		.map(x => `${x.p.replace(home, "~")} ${gb(x.b)} GB`);
}
