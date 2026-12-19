/**
 * /health agents view (was /pulse): hours per category per column (weeks, days or one day), % of the latest column, one stacked bar per
 * column, and the top 5 avoidable wait sources. Plain monospace, at most ~46 chars wide so it fits a phone.
 */
import { avoidable, pattern, type Row } from "./time-classify.ts";

const DAY = 86400_000;
export type Span = "month" | "week" | "day";
export type Opts = { span: Span; repo: string };

/** `/health agents [week|day] [repo]` -> options. */
export function parseArgs(args: string): Opts {
	let span: Span = "month", repo = "";
	for (const w of String(args ?? "").trim().split(/\s+/).filter(Boolean)) { if (w === "week" || w === "day") span = w; else repo = w; }
	return { span, repo };
}

/** Display rows, in order, with their bar letter. Waits split into needed (per kind) and avoidable (all kinds). */
const LINES: [string, string][] = [["model", "M"], ["files", "F"], ["bash", "b"], ["local tests", "T"], ["commit hook", "H"], ["DGX ssh", "D"], ["PR/CI cmds", "P"], ["agents/user", "A"], ["other tools", "o"],
	["wait ci", "c"], ["wait deploy", "d"], ["wait dgx", "g"], ["wait tests", "t"], ["wait other", "w"], ["avoidable", "X"]];

const localMidnight = (t: number) => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };
/** Column starts: 4 weeks, 7 days or today. */
export function columns(span: Span, now: number): number[] {
	const today = localMidnight(now);
	if (span === "day") return [today];
	if (span === "week") return Array.from({ length: 7 }, (_, i) => today - (6 - i) * DAY);
	return Array.from({ length: 4 }, (_, i) => today - (27 - i * 7) * DAY);
}
const label = (t: number) => { const d = new Date(t); return `${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

/** Group rows per session and mark avoidable waits. */
function marked(rows: (Row & { file?: string })[]): (Row & { why: string })[] {
	const by = new Map<string, Row[]>();
	for (const r of rows) { const k = r.file ?? r.session; (by.get(k) ?? by.set(k, []).get(k)!).push(r); }
	const out: (Row & { why: string })[] = [];
	for (const list of by.values()) {
		const tools = list.filter((r) => r.tool !== "model").sort((a, b) => a.at - b.at), why = avoidable(tools);
		tools.forEach((r, i) => out.push({ ...r, why: why[i]! }));
		for (const r of list) if (r.tool === "model") out.push({ ...r, why: "" });
	}
	return out;
}
const lineOf = (r: Row & { why: string }) => r.kind ? (r.why ? "avoidable" : `wait ${r.kind}`) : r.cat;

type Table = { cols: number[]; h: Map<string, number[]>; totals: number[]; m: (Row & { why: string })[] };
function table(rows: Row[], o: Opts, now: number): Table {
	const cols = columns(o.span, now), end = localMidnight(now) + DAY, step = o.span === "month" ? 7 * DAY : DAY;
	const m = marked(rows.filter((r) => r.at >= cols[0]! && r.at < end));
	const h = new Map<string, number[]>(LINES.map(([k]) => [k, cols.map(() => 0)]));
	for (const r of m) { const c = Math.floor((r.at - cols[0]!) / step); const row = h.get(lineOf(r)); if (row && c >= 0 && c < cols.length) row[c]! += r.sec / 3600; }
	return { cols, h, m, totals: cols.map((_, c) => [...h.values()].reduce((s, v) => s + v[c]!, 0)) };
}

function grid({ cols, h, totals }: Table, o: Opts, shown: [string, string][]): string[] {
	const w = o.span === "week" ? 5 : 6, pct = o.span === "month", last = cols.length - 1;
	const fmt = (x: number) => (x >= 10 ? x.toFixed(0) : x.toFixed(1)).padStart(w);
	const share = (x: number) => pct ? `${totals[last] ? Math.round((100 * x) / totals[last]!) : 0}%`.padStart(5) : "";
	const out = ["".padEnd(11) + cols.map((c) => (o.span === "week" ? label(c).slice(3) : label(c)).padStart(w)).join("") + (pct ? "    %" : "")];
	for (const [k] of shown) { const v = h.get(k)!; out.push(k.padEnd(11) + v.map(fmt).join("") + share(v[last]!)); }
	out.push("total".padEnd(11) + totals.map(fmt).join(""));
	return out;
}

function bars({ cols, h, totals }: Table, shown: [string, string][]): string[] {
	const max = Math.max(...totals, 0.001), W = 30, out: string[] = [];
	for (let c = 0; c < cols.length; c++) out.push(`${label(cols[c]!)} ${shown.map(([k, ch]) => ch.repeat(Math.round((W * h.get(k)![c]!) / max))).join("")}`);
	let leg = "";
	for (const [k, ch] of shown) { const p = `${ch} ${k}`; if (leg && leg.length + p.length + 2 > 46) { out.push(leg); leg = ""; } leg += (leg ? ", " : "") + p; }
	out.push(leg);
	return out;
}

function topAvoidable(m: (Row & { why: string })[]): string[] {
	const top = new Map<string, { n: number; s: number }>();
	for (const r of m) if (r.why) { const k = pattern(r); const t = top.get(k) ?? { n: 0, s: 0 }; t.n++; t.s += r.sec; top.set(k, t); }
	const best = [...top].sort((a, b) => b[1].s - a[1].s).slice(0, 5);
	return [best.length ? "Top avoidable waits (count, hours)" : "No avoidable waits", ...best.map(([k, v]) => `${String(v.n).padStart(4)} ${(v.s / 3600).toFixed(1).padStart(5)}h  ${k}`)];
}

export function render(rows: Row[], o: Opts, now = Date.now()): string[] {
	const t = table(rows, o, now), shown = LINES.filter(([k]) => t.h.get(k)!.some((v) => v >= 0.05));
	const title = `Agent time, ${o.span === "month" ? "last 4 weeks" : o.span === "week" ? "last 7 days" : "today"}${o.repo ? `, repo ~${o.repo}` : ""} (hours)`;
	return [title, "", ...grid(t, o, shown), "", ...bars(t, shown), "", ...topAvoidable(t.m), "", ...sessionLines(rows, o, now)];
}

/**
 * brook 12-14: one line per session. Healthy = more than 60% of the session's time is the agent's own work (thinking,
 * writing); most time on CI or waiting is bad.
 * - agent = model + files (read, edit, write); wait = every wait:* + PR/CI cmds (polling gh/pr); run = bash, local
 *   tests, commit hook, DGX ssh. Subagents, chat and other tools count in the total only.
 * - wall = the session's first call to its last call's end in the window; the % are of its tracked time (the sum of
 *   its calls and model gaps), so time with nobody working does not count.
 * - verdict: `ok` when agent >= 60%, else the top 3 wait sources (command pattern, hours); none = the top 3 run ones.
 * Window: the last 24 h by default, `week` = 7 days, `day` = today. Sessions under 5 min of tracked time are left out.
 */
const AGENT = new Set(["model", "files"]), RUN = new Set(["bash", "local tests", "commit hook", "DGX ssh"]);
const bucket = (r: Row) => AGENT.has(r.cat) ? "agent" : r.kind || r.cat === "PR/CI cmds" ? "wait" : RUN.has(r.cat) ? "run" : "";
/** A wait or run source: its command without a leading `cd <dir> &&` and sleeps, digits as N, 28 chars. */
const source = (r: Row) => {
	const cmd = r.cmd.replace(/^\s*cd\s+\S+\s*(&&|;)\s*/, "").replace(/\bsleep\s+\d+\s*(;|&&)?\s*/g, "").replace(/\d+/g, "N").replace(/\s+/g, " ").trim();
	return `${r.kind || (r.cat === "PR/CI cmds" ? "pr" : r.cat)}: ${cmd || "sleep"}`.slice(0, 28);
};
const hours = (s: number) => s >= 36000 ? `${(s / 3600).toFixed(0)}h` : `${(s / 3600).toFixed(1)}h`;

type SessionRow = Row & { file?: string; name?: string; cwd?: string };
type Sums = { sec: Record<string, number>; src: Record<"wait" | "run", Map<string, number>>; start: number; end: number };

/** One session's seconds per bucket, its wait and run sources, and its first and last moment. */
function sums(list: SessionRow[]): Sums {
	const t: Sums = { sec: { agent: 0, wait: 0, run: 0, "": 0 }, src: { wait: new Map(), run: new Map() }, start: Infinity, end: 0 };
	for (const r of list) {
		const b = bucket(r), k = source(r);
		t.sec[b]! += r.sec;
		if (b === "wait" || b === "run") t.src[b].set(k, (t.src[b].get(k) ?? 0) + r.sec);
		t.start = Math.min(t.start, r.at); t.end = Math.max(t.end, r.at + r.sec * 1000);
	}
	return t;
}

/** `ok` at agent >= 60%, else the top 3 wait sources (none: the top 3 run ones). */
function verdict(t: Sums, agentPct: number): string {
	if (agentPct >= 60) return "ok";
	const from = t.src.wait.size ? t.src.wait : t.src.run;
	return [...from].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, v]) => `${hours(v)} ${k}`).join("; ") || "low agent";
}

function sessionLine(list: SessionRow[]): { line: string; total: number } | undefined {
	const t = sums(list), total = Object.values(t.sec).reduce((a, b) => a + b, 0);
	if (total < 300) return undefined;
	const pct = (k: string) => Math.round((100 * t.sec[k]!) / total);
	const r0 = list[0]!, name = (r0.name || `${(r0.cwd ?? "").split("/").filter(Boolean).at(-1) ?? "?"} ${r0.session.slice(-4)}`).slice(0, 16);
	return { total, line: `${name.padEnd(16)} ${hours((t.end - t.start) / 1000).padStart(5)} ${String(pct("agent")).padStart(5)}% ${String(pct("wait")).padStart(3)}% ${String(pct("run")).padStart(3)}%  ${verdict(t, pct("agent"))}` };
}

/** @public used by tests */
export function sessionLines(rows: SessionRow[], o: Opts, now = Date.now()): string[] {
	const from = o.span === "month" ? now - DAY : columns(o.span, now)[0]!;
	const by = new Map<string, SessionRow[]>();
	for (const r of rows) if (r.at >= from && r.at < now) { const k = r.file ?? r.session; (by.get(k) ?? by.set(k, []).get(k)!).push(r); }
	const out = [...by.values()].map(sessionLine).filter((x) => !!x);
	const head = `Sessions, ${o.span === "month" ? "last 24 h" : o.span === "week" ? "last 7 days" : "today"} (ok = agent >= 60%)`;
	if (!out.length) return [head, "No session with 5 min of work"];
	return [head, `${"session".padEnd(16)} ${"wall".padStart(5)} ${"agent".padStart(6)} ${"wait".padStart(4)} ${"run".padStart(4)}  verdict`, ...out.sort((a, b) => b.total - a.total).map((x) => x.line)];
}
