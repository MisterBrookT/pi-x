/**
 * /time view: hours per category per column (weeks, days or one day), % of the latest column, one stacked bar per
 * column, and the top 5 avoidable wait sources. Plain monospace, at most ~46 chars wide so it fits a phone.
 */
import { avoidable, pattern, type Row } from "./classify.ts";

const DAY = 86400_000;
export type Span = "month" | "week" | "day";
export type Opts = { span: Span; repo: string };

/** `/time [week|day] [repo]` -> options. */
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
	return [title, "", ...grid(t, o, shown), "", ...bars(t, shown), "", ...topAvoidable(t.m)];
}
