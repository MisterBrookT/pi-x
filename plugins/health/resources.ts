// Machine resource checks for the health runner: memory pressure / swap (sustained) and free disk (with hysteresis).
// Readers are injected so tests use fakes; the state lives in phi.db kv.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, statfsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { kvGet, kvSet } from "../core/phidb.ts";

const GB = 1024 ** 3;
const PRESSURE_WARN = 2; // kern.memorystatus_vm_pressure_level: 1 normal, 2 warn, 4 critical
export const PRESSURE_CRITICAL = 4;
export const SWAP_USED_MAX_BYTES = 8 * GB;
const SWAP_USED_MAX_SHARE = 0.5; // of the swap file total
export const MEMORY_SAMPLES = 3; // consecutive runner samples to open and to close the alert
export const DISK_MIN_FREE_BYTES = 15 * GB;
export const DISK_MARGIN_BYTES = 2 * GB; // the alert closes only above min + margin
const DISK_VOLUME = "/System/Volumes/Data";
const MEMORY_KEY = "health-memory";
const DISK_KEY = "health-disk-alert";

export type MemorySample = { pressure: number; swapUsed: number; swapTotal: number };
export type MemoryState = { bad: number; good: number; alert: boolean };
const gb = (b: number) => (b / GB).toFixed(1);

export function memoryProblem(s: MemorySample): string {
	const parts: string[] = [];
	if (s.pressure >= PRESSURE_WARN) parts.push(`memory pressure ${s.pressure >= PRESSURE_CRITICAL ? "critical" : "warn"}`);
	if (s.swapUsed > SWAP_USED_MAX_BYTES || (s.swapTotal > 0 && s.swapUsed / s.swapTotal > SWAP_USED_MAX_SHARE)) parts.push(`swap ${gb(s.swapUsed)} of ${gb(s.swapTotal)} GB used`);
	return parts.join(", ");
}

/** One sample per runner run; alert after MEMORY_SAMPLES bad in a row, close after MEMORY_SAMPLES good in a row. */
export function checkMemory(o: { read: () => MemorySample; state?: () => MemoryState | undefined; save?: (s: MemoryState) => void }) {
	const prev = (o.state ?? (() => kvGet<MemoryState | undefined>(MEMORY_KEY, undefined)))() ?? { bad: 0, good: 0, alert: false };
	const problem = memoryProblem(o.read());
	const next: MemoryState = problem
		? { bad: prev.bad + 1, good: 0, alert: prev.alert || prev.bad + 1 >= MEMORY_SAMPLES }
		: { bad: 0, good: prev.good + 1, alert: prev.alert && prev.good + 1 < MEMORY_SAMPLES };
	(o.save ?? (s => kvSet(MEMORY_KEY, s)))(next);
	return next.alert ? { fail: `memory: ${problem || "recovering"} (${next.bad >= MEMORY_SAMPLES ? `${next.bad} samples in a row` : `${next.good} of ${MEMORY_SAMPLES} good samples`}); close heavy apps or sessions` } : {};
}

/** Free space on the data volume; opens below DISK_MIN_FREE_BYTES, closes above it plus DISK_MARGIN_BYTES. */
export function checkDisk(o: { freeBytes: () => number; hints?: () => string[]; alerting?: () => boolean; save?: (a: boolean) => void }) {
	const free = o.freeBytes(), was = (o.alerting ?? (() => kvGet<boolean>(DISK_KEY, false) === true))();
	const alert = free < DISK_MIN_FREE_BYTES || (was && free < DISK_MIN_FREE_BYTES + DISK_MARGIN_BYTES);
	(o.save ?? (a => kvSet(DISK_KEY, a)))(alert);
	if (!alert) return {};
	const hints = (o.hints ?? (() => []))();
	return { fail: `disk: ${gb(free)} GB free on the data volume (alert below ${gb(DISK_MIN_FREE_BYTES)} GB); biggest Phi dirs: ${hints.length ? hints.join(", ") : "none found"}` };
}

const sysctl = (name: string) => execFileSync("sysctl", ["-n", name], { encoding: "utf8" }).trim();
const UNIT: Record<string, number> = { K: 1024, M: 1024 ** 2, G: GB };
export function parseSwap(text: string): { used: number; total: number } {
	const v = (k: string) => { const m = text.match(new RegExp(`${k} = ([\\d.]+)([KMG])`)); if (!m) throw new Error(`cannot read ${k} from vm.swapusage: ${text}`); return Number(m[1]) * UNIT[m[2]]; };
	return { used: v("used"), total: v("total") };
}
export const readMemory = (): MemorySample => {
	const s = parseSwap(sysctl("vm.swapusage"));
	return { pressure: Number(sysctl("kern.memorystatus_vm_pressure_level")), swapUsed: s.used, swapTotal: s.total };
};
export const readFreeBytes = (): number => { const s = statfsSync(DISK_VOLUME); return s.bavail * s.bsize; };

const duKb = (p: string) => Number(execFileSync("du", ["-sk", p], { encoding: "utf8", timeout: 60_000 }).split("\t")[0]) * 1024;
/** The biggest Phi-owned dirs: ~/.phi subdirs and sibling phi-* worktrees, largest first. */
export function phiDirHints(home = homedir(), top = 4, size: (p: string) => number = duKb): string[] {
	const dirs = (parent: string, keep: (n: string) => boolean) => existsSync(parent) ? readdirSync(parent).filter(keep).map(n => join(parent, n)) : [];
	const all = [...dirs(join(home, ".phi"), () => true), ...dirs(join(home, "workspace/tools"), n => n.startsWith("phi-"))];
	return all.map(p => { try { return { p, b: size(p) }; } catch { return { p, b: 0 }; } }).sort((a, b) => b.b - a.b).slice(0, top).filter(x => x.b > 0)
		.map(x => `${x.p.replace(home, "~")} ${gb(x.b)} GB`);
}
