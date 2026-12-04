// brook 12-05 ("Mac slow, typing lags"): heavy work started by agent sessions in other repos (pytest -n, a TLA+ checker,
// builds) competed with Otty and the hub. A load watchdog in the health plugin, not a new daemon:
//  - every 60 s: the 5-min load average; when it stays above LOAD_PER_CORE x cores (os.cpus()) for SUSTAIN_MS, one 4u
//    item names the top 3 processes (command, CPU, elapsed, cwd) and the pi session that started each (parent pid chain
//    up to a pi process; its name from the proc-usage rows each Pix process writes, health/usage.ts).
//  - once a day: leftovers. The iOS Simulator running > SIM_IDLE_MS with no `scripts/sim` dev server, and a LaunchAgent
//    whose run count grew by >= RESTARTS_PER_DAY in a day with a failing last exit (a restart loop).
// Every Pix session ticks; the state is in pix.db kv, so sessions share one episode. An episode fires once and re-arms
// only after the load drops below the threshold; items carry a sourceKey, so a new one replaces the old (no spam).
import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { cpus, homedir, loadavg } from "node:os";
import { join } from "node:path";
import { kvGet, kvSet, logRead } from "../core/pixdb.ts";

// The thresholds, in one place (docs/code_quality.md "Resource use").
const LOAD_PER_CORE = 1.0;
const SUSTAIN_MS = 10 * 60_000;
const SIM_IDLE_MS = 6 * 3600_000;
const RESTARTS_PER_DAY = 20;
/** @public */
export const DAY_MS = 86400_000;
/** @public */
export const loadThreshold = (cores = cpus().length) => cores * LOAD_PER_CORE;

type Proc = { pid: number; ppid: number; cpu: number; etime: string; command: string };
export type State = { overSince?: number; fired?: boolean; dailyAt?: number; runs?: Record<string, number> };
type Probe = {
	now: number; load5: number; cores: number;
	procs: () => Proc[]; cwdOf: (pid: number) => string | undefined; sessionName: (pid: number) => string | undefined;
	agents?: () => { label: string; runs: number; exit: number }[];
};
export type Item = { text: string; sourceKey: string };

/** ps etime ([[dd-]hh:]mm:ss) in ms. */
function etimeMs(e: string): number {
	const [d, rest] = e.includes("-") ? e.split("-") : ["0", e];
	const p = rest.split(":").map(Number); while (p.length < 3) p.unshift(0);
	return ((Number(d) * 24 + p[0]) * 60 + p[1]) * 60_000 + p[2] * 1000;
}
const isPi = (c: string) => /(^|\/)pi(\s|$)|pi-coding-agent|\/pix\/bin\//.test(c);
/** Walk the parent chain to the nearest pi process; that pi's session name, or undefined. */
function sessionFor(pid: number, procs: Proc[], name: (pid: number) => string | undefined): string | undefined {
	const by = new Map(procs.map(p => [p.pid, p]));
	for (let p = by.get(pid)?.ppid, n = 0; p && p > 1 && n < 50; p = by.get(p)?.ppid, n++) {
		const q = by.get(p); if (!q) return;
		if (isPi(q.command)) return name(p) ?? `pi pid ${p}`;
	}
}
const short = (c: string) => c.length > 80 ? c.slice(0, 77) + "..." : c;

/** @public One tick. Returns the new state and the items to add (at most one load item per episode). */
export function tick(s: State, p: Probe): { state: State; items: Item[] } {
	const items: Item[] = [], st: State = { ...s };
	if (p.load5 > loadThreshold(p.cores)) {
		st.overSince ??= p.now;
		if (!st.fired && p.now - st.overSince >= SUSTAIN_MS) {
			st.fired = true;
			const all = p.procs(), top = [...all].sort((a, b) => b.cpu - a.cpu).slice(0, 3);
			const lines = top.map(t => { const who = sessionFor(t.pid, all, p.sessionName), cwd = p.cwdOf(t.pid);
				return `${short(t.command)} (${Math.round(t.cpu)}% CPU, ${t.etime}${cwd ? `, ${cwd}` : ""}${who ? `, from session ${who}` : ""})`; });
			items.push({ sourceKey: "health-load", text: `Mac load ${p.load5.toFixed(1)} over ${loadThreshold(p.cores)} for 10+ min; top: ${lines.join("; ")}` });
		}
	} else { st.overSince = undefined; st.fired = false; }
	if (!st.dailyAt || p.now - st.dailyAt >= DAY_MS) { st.dailyAt = p.now; items.push(...leftovers(st, p)); }
	return { state: st, items };
}

function leftovers(st: State, p: Probe): Item[] {
	const out: Item[] = [], all = p.procs();
	const sim = all.find(x => /Simulator\.app\/Contents\/MacOS\/Simulator\b/.test(x.command));
	if (sim && etimeMs(sim.etime) > SIM_IDLE_MS && !all.some(x => /sim-dev\.mjs/.test(x.command)))
		out.push({ sourceKey: "health-sim", text: `iOS Simulator running ${sim.etime} with no sim dev server; quit it (scripts/sim stop does not)` });
	const prev = st.runs ?? {}, now: Record<string, number> = {};
	for (const a of p.agents?.() ?? []) {
		now[a.label] = a.runs;
		if (a.label in prev && a.runs - prev[a.label] >= RESTARTS_PER_DAY && a.exit !== 0)
			out.push({ sourceKey: `health-launchd-${a.label}`, text: `launchd job ${a.label} restarted ${a.runs - prev[a.label]} times in a day, last exit ${a.exit}` });
	}
	st.runs = now;
	return out;
}

// Real probes (darwin).
function psProcs(): Proc[] {
	const out = execFileSync("ps", ["-Ao", "pid=,ppid=,pcpu=,etime=,command="], { encoding: "utf8", maxBuffer: 16 << 20 });
	return out.split("\n").map(l => /^\s*(\d+)\s+(\d+)\s+([\d.]+)\s+(\S+)\s+(.*)$/.exec(l)).filter(Boolean)
		.map(m => ({ pid: +m![1], ppid: +m![2], cpu: +m![3], etime: m![4], command: m![5] }));
}
function cwdOf(pid: number) {
	try { return /\nn(.+)/.exec(execFileSync("lsof", ["-a", "-p", String(pid), "-d", "cwd", "-Fn"], { encoding: "utf8", timeout: 3000 }))?.[1]; } catch { return undefined; }
}
function sessionName(pid: number) {
	const rows = logRead("proc-usage", Date.now() - 3600_000).filter(r => r.data?.pid === pid);
	const r = rows.at(-1)?.data; return r?.name || r?.session;
}
function agents() {
	const uid = process.getuid?.() ?? 0, out: { label: string; runs: number; exit: number }[] = [];
	let files: string[] = []; try { files = readdirSync(join(homedir(), "Library/LaunchAgents")).filter(f => f.endsWith(".plist")); } catch {}
	for (const f of files) {
		const label = f.slice(0, -6);
		try { const t = execFileSync("launchctl", ["print", `gui/${uid}/${label}`], { encoding: "utf8", timeout: 3000 });
			const runs = /\bruns = (\d+)/.exec(t), exit = /last exit code = (-?\d+)/.exec(t);
			if (runs) out.push({ label, runs: +runs[1], exit: exit ? +exit[1] : 0 }); } catch {}
	}
	return out;
}

const KEY = "health-load-watch";
/** The 60 s tick with real probes; adds items through 4u (lazy import: a plugin imports only core statically). */
export async function watchOnce(add?: (i: Item) => void) {
	if (process.platform !== "darwin" || process.env.PI_SUBAGENT_CHILD) return;
	const r = tick(kvGet<State>(KEY, {}), { now: Date.now(), load5: loadavg()[1], cores: cpus().length, procs: psProcs, cwdOf, sessionName, agents });
	kvSet(KEY, r.state);
	if (!r.items.length) return;
	const put = add ?? (await import("../foryou/items.ts")).addItem as any;
	for (const i of r.items) put({ ...i, source: "phi health" });
}
