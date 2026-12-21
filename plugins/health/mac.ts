// /health mac (brook 12-19): CPU load, memory pressure, swap, and who is heavy: every process grouped to the Phi session
// or job that owns it through the process tree. Owners: Phi processes from the 1-minute proc-usage rows (usage.ts, pid +
// session name) and job shells from the job guard's pid files (plugins/job/memory.ts writes <tmp>/phi-jobs/phi-job-*.json).
// A process belongs to its nearest owning ancestor; one with none is grouped by its command.
// brook 12-19: a session goes by its chat board name ('phi/worker-2', plugins/chat), not a subagent brief's first words;
// else its session name, else its folder.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { loadavg } from "node:os";
import { join } from "node:path";
import { board } from "../chat/chat.ts";
import { parseSwap } from "./resources.ts";
import { tmpdir as tmpdirOf } from "node:os";
import type { Section } from "./view.ts";

export type PsRow = { pid: number; ppid: number; cpu: number; rssKb: number; comm: string };
export type Owner = { pid: number; name: string; kind: "session" | "job" };
export type Group = { name: string; kind: "session" | "job" | "command"; procs: number; cpu: number; rssKb: number; comms: Record<string, number> };
export type MacSample = { load: number[]; pressure: number; swapUsed: number; swapTotal: number; ps: PsRow[]; owners: Owner[] };

/** `ps -axo pid=,ppid=,%cpu=,rss=,comm=`. */
export function parsePsTree(text: string): PsRow[] {
	return text.split("\n").map(l => l.trim().match(/^(\d+)\s+(\d+)\s+([\d.]+)\s+(\d+)\s+(.+)$/)).filter(m => !!m)
		.map(m => ({ pid: +m![1]!, ppid: +m![2]!, cpu: +m![3]!, rssKb: +m![4]!, comm: m![5]!.replace(/^.*\//, "") }));
}

/** Group processes by owner (nearest owning ancestor, jobs before sessions when both match the same pid). */
export function groupProcs(ps: PsRow[], owners: Owner[]): Group[] {
	const parent = new Map(ps.map(p => [p.pid, p.ppid])), own = new Map<number, Owner>();
	for (const o of owners) if (!own.has(o.pid) || o.kind === "job") own.set(o.pid, o);
	const groups = new Map<string, Group>();
	const ownerOf = (pid: number) => { let o: Owner | undefined, cur: number | undefined = pid; for (let hops = 0; cur && cur > 1 && hops < 64 && !o; hops++) { o = own.get(cur); cur = parent.get(cur); } return o; };
	for (const p of ps) {
		const o = ownerOf(p.pid);
		const key = o ? `${o.kind}:${o.name}` : `command:${p.comm}`;
		const g = groups.get(key) ?? { name: o?.name ?? p.comm, kind: o?.kind ?? "command", procs: 0, cpu: 0, rssKb: 0, comms: {} };
		g.procs++; g.cpu += p.cpu; g.rssKb += p.rssKb; g.comms[p.comm] = (g.comms[p.comm] ?? 0) + 1;
		groups.set(key, g);
	}
	return [...groups.values()].sort((a, b) => b.cpu - a.cpu || b.rssKb - a.rssKb);
}

const gb = (kb: number) => `${(kb / 2 ** 20).toFixed(1)} GB`;
/** 'docapp (session): 20 processes (clang x18), CPU 3400%, 9.1 GB'. */
export function groupLine(g: Group): string {
	const top = Object.entries(g.comms).sort((a, b) => b[1] - a[1]).slice(0, 2).map(([c, n]) => n > 1 ? `${c} x${n}` : c).join(", ");
	return `${g.name.length > 40 ? `${g.name.slice(0, 39)}…` : g.name} (${g.kind}): ${g.procs} process${g.procs === 1 ? "" : "es"}${g.kind === "command" ? "" : ` (${top})`}, CPU ${Math.round(g.cpu)}%, ${gb(g.rssKb)}`;
}
const PRESSURE: Record<number, string> = { 1: "normal", 2: "warn", 4: "critical" };
const heavy = (g: Group, cores: number) => g.cpu >= 100 * Math.max(2, cores / 4) || g.rssKb >= 4 * 2 ** 20;

export function macSections(s: MacSample, cores = 10, top = 12): Section[] {
	const groups = groupProcs(s.ps, s.owners);
	return [
		{ title: "Mac", red: s.pressure >= 4 || s.load[0]! > cores * 2, lines: [`load ${s.load.map(x => x.toFixed(1)).join(" / ")} (1/5/15 min, ${cores} cores)`, `memory pressure ${PRESSURE[s.pressure] ?? s.pressure}, swap ${gb(s.swapUsed)} of ${gb(s.swapTotal)}`] },
		{ title: "Top by CPU (sessions and jobs by process tree; the rest by command)", lines: groups.slice(0, top).map(g => `${heavy(g, cores) ? "! " : "  "}${groupLine(g)}`) },
	];
}
export function macSummary(s: MacSample, cores = 10): { red: boolean; text: string } {
	const g = groupProcs(s.ps, s.owners)[0];
	return { red: s.pressure >= 4 || s.load[0]! > cores * 2, text: `mac: load ${s.load[0]!.toFixed(1)}, memory ${PRESSURE[s.pressure] ?? s.pressure}${g ? `; heaviest ${groupLine(g)}` : ""}` };
}

/** Phi sessions from the last 3 min of proc-usage rows (named by the board), plus live job shells from their pid files. */
type ProcessRecord = { pid: number; name?: string; session?: string; cwd?: string };
export type ProcUsage = (since: number) => { at: number; data: ProcessRecord }[];
const ownerLabel = (d: ProcessRecord) => d.name || d.cwd?.split("/").at(-1) || `pid ${d.pid}`;
/** `procUsage`: the Phi app's 1-minute proc-usage rows (usage-store.ts); without them only job shells are owned. */
export function readOwners(now = Date.now(), dir = join(tmpdirOf(), "phi-jobs"), procUsage: ProcUsage = () => []): Owner[] {
	const out: Owner[] = [];
	const live = (() => { try { return board(); } catch { return []; } })();
	const bySession = new Map(live.filter(p => p.session).map(p => [p.session, p.name])), byPid = new Map(live.map(p => [p.pid, p.name]));
	const boardName = (d: { pid: number; session?: string }) => (d.session && bySession.get(d.session)) || byPid.get(d.pid);
	for (const r of procUsage(now - 3 * 60_000)) { const d = r.data; if (d?.pid) out.push({ pid: d.pid, kind: "session", name: boardName(d) || ownerLabel(d) }); }
	for (const f of existsSync(dir) ? readdirSync(dir).filter(n => /^phi-job-.*\.json$/.test(n)) : []) {
		try { const j = JSON.parse(readFileSync(join(dir, f), "utf8")); const pid = Number(readFileSync(join(dir, f.replace(/\.json$/, ".pid")), "utf8")); if (pid) out.push({ pid, kind: "job", name: `${j.session ? `${j.session}: ` : ""}${j.label}` }); } catch { /* not started yet or gone */ }
	}
	return out;
}
const sysctl = (n: string) => execFileSync("sysctl", ["-n", n], { encoding: "utf8" }).trim();
export function readMac(procUsage?: ProcUsage): MacSample {
	const sw = parseSwap(sysctl("vm.swapusage"));
	return { load: loadavg(), pressure: Number(sysctl("kern.memorystatus_vm_pressure_level")), swapUsed: sw.used / 1024, swapTotal: sw.total / 1024,
		ps: parsePsTree(execFileSync("ps", ["-axo", "pid=,ppid=,%cpu=,rss=,comm="], { encoding: "utf8", maxBuffer: 16 << 20 })), owners: readOwners(Date.now(), undefined, procUsage) };
}
