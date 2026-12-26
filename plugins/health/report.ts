/**
 * /health: a read-only terminal report of brook's rhythm (brook 11-23: "sleep and work hours, the sawtooth; just measure,
 * don't hard-code my expectation; no effect on anything running; simple symbols in the terminal, like Pi's /session").
 * Source: ~/.phi/history.db (already indexed). brook's messages = user rows in top-level sessions, minus slash commands,
 * 4u/chat batches and pasted files; agent activity = assistant rows (any session, subagents included).
 * Thresholds below are the defaults brook left to us (11-23 "you decide"): block >= 60 min quiet, dive-in gap 10 min,
 * rest day < 2 h active.
 */
import { DatabaseSync } from "node:sqlite";
import { homedir } from "node:os";
import { join } from "node:path";
import { isBrookText } from "./rules.ts";
import { phiHome } from "../shared/phi-home.ts";

const BLOCK_MIN = 60, DIVE_GAP_MIN = 10, REST_ACTIVE_H = 2, CELL_MIN = 15;
const MIN = 60_000, DAY = 24 * 60 * MIN;

export type Rows = { mine: number[]; agent: number[] };

/** Read message times (ms) since `from`. */
function readRows(from: number, db = process.env.PHI_HISTORY_DB ?? join(phiHome(), "history.db")): Rows {
	const d = new DatabaseSync(db, { readOnly: true });
	try {
		const since = new Date(from).toISOString();
		const mine = (d.prepare("select at, text, file from docs where role='user' and at >= ? order by at").all(since) as any[])
			.filter(r => !String(r.file).includes("/run-") && isBrookText(String(r.text)) && !/^\[(for you|4u)/i.test(String(r.text).trim()) && !String(r.text).trim().startsWith("<file name="))
			.map(r => Date.parse(r.at));
		const agent = (d.prepare("select at from docs where role='assistant' and at >= ? order by at").all(since) as any[]).map(r => Date.parse(r.at));
		return { mine: [...new Set(mine)].sort((a, b) => a - b), agent };
	} finally { d.close(); }
}

const localMidnight = (t: number) => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };
const hhmm = (t: number) => { const d = new Date(t); return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };
const h1 = (ms: number) => `${(ms / 3600_000).toFixed(1)}h`;

export type Day = { start: number; cells: number[]; sleep?: { from: number; to: number }; activeMs: number; blocks: number; after22: number; dives: { from: number; to: number }[] };

/** Per-day stats. Active = covered by a dive-in (messages less than DIVE_GAP apart, each padded to the gap). */
export function days(rows: Rows, n: number, now = Date.now()): Day[] {
	const today = localMidnight(now), out: Day[] = [];
	for (let i = n - 1; i >= 0; i--) {
		const start = today - i * DAY, end = Math.min(start + DAY, now);
		const msgs = rows.mine.filter(t => t >= start && t < start + DAY);
		const cells = Array.from({ length: (24 * 60) / CELL_MIN }, (_, k) => msgs.filter(t => Math.floor((t - start) / (CELL_MIN * MIN)) === k).length);
		const dives: { from: number; to: number }[] = [];
		for (const t of msgs) { const last = dives.at(-1); if (last && t - last.to <= DIVE_GAP_MIN * MIN) last.to = t; else dives.push({ from: t, to: t }); }
		const activeMs = dives.reduce((s, d) => s + (d.to - d.from) + DIVE_GAP_MIN * MIN, 0);
		// Sleep: the longest quiet gap that ends this day and starts before its 06:00 (the night into this morning).
		const around = rows.mine.filter(t => t >= start - 12 * 3600_000 && t < start + DAY);
		let sleep: Day["sleep"];
		for (let k = 1; k < around.length; k++) { const a = around[k - 1]!, b = around[k]!; if (b > start && a < start + 6 * 3600_000 && (!sleep || b - a > sleep.to - sleep.from)) sleep = { from: a, to: b }; }
		// Free blocks: quiet gaps >= BLOCK_MIN between the first and last message of the day, outside the sleep gap.
		let blocks = 0;
		for (let k = 1; k < msgs.length; k++) { const g = msgs[k]! - msgs[k - 1]!; if (g >= BLOCK_MIN * MIN && !(sleep && msgs[k - 1] === sleep.from)) blocks++; }
		const after22 = msgs.filter(t => new Date(t).getHours() >= 22).length;
		out.push({ start, cells, sleep, activeMs, blocks, after22, dives });
		void end;
	}
	return out;
}

/** After each dive-in, how long agents kept answering with brook quiet (until his next message or a 30 min agent silence). */
export function agentAlone(rows: Rows, dives: { from: number; to: number }[]): number[] {
	return dives.map((d, i) => {
		const next = dives[i + 1]?.from ?? Infinity;
		let last = d.to;
		for (const t of rows.agent) { if (t <= d.to) continue; if (t >= next || t - last > 30 * MIN) break; last = t; }
		return last - d.to;
	});
}

const WEEK = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
/** One char per hour (4 cells): █ busy, ▄ some, ░ quiet hour, space = a little. */
function strip(cells: number[]): string {
	let s = "";
	for (let h = 0; h < 24; h++) { const n = cells.slice(h * 4, h * 4 + 4).reduce((a, b) => a + b, 0); s += n >= 4 ? "█" : n >= 1 ? "▄" : "░"; }
	return s;
}

export function renderReport(rows: Rows, n = 14, now = Date.now()): string[] {
	const ds = days(rows, n, now), avg = (xs: number[]) => xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0;
	const lines = [`Health  last ${n} days`, "", `Day        0     6     12    18    24  sleep  active  blocks  after22`];
	for (const d of ds) {
		const date = new Date(d.start), label = `${WEEK[date.getDay()]} ${String(date.getDate()).padStart(2, "0")}`;
		const sl = d.sleep ? h1(d.sleep.to - d.sleep.from) : "-";
		lines.push(`${label.padEnd(10)} ${strip(d.cells)}  ${sl.padStart(5)}  ${h1(d.activeMs).padStart(6)}  ${String(d.blocks).padStart(6)}  ${String(d.after22).padStart(7)}`);
	}
	lines.push("", "█ busy hour  ▄ some messages  ░ quiet hour", "");
	const sleeps = ds.filter(d => d.sleep).map(d => d.sleep!);
	const mid = (ts: number[]) => { const m = ts.map(t => { const x = new Date(t); return x.getHours() * 60 + x.getMinutes(); }).sort((a, b) => a - b)[Math.floor(ts.length / 2)] ?? 0; return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`; };
	lines.push(!sleeps.length ? "Sleep     no full night in range" : `Sleep     longest quiet stretch, avg ${h1(avg(sleeps.map(s => s.to - s.from)))}, usually ${mid(sleeps.map(s => s.from))} to ${mid(sleeps.map(s => s.to))}`);
	lines.push(`After 22  messages after 10 pm, avg ${Math.round(avg(ds.map(d => d.after22)))} a day`);
	lines.push(`Active    time in dive-ins, avg ${h1(avg(ds.map(d => d.activeMs)))} a day`);
	const dives = ds.flatMap(d => d.dives), alone = agentAlone(rows, dives);
	lines.push(`Rhythm    ${Math.round(dives.length / n)} dive-ins a day, avg ${Math.round(avg(dives.map(d => d.to - d.from + DIVE_GAP_MIN * MIN)) / MIN)} min; agents run alone after, avg ${Math.round(avg(alone) / MIN)} min`);
	lines.push(`Blocks    quiet ${BLOCK_MIN} min or more in the day, avg ${avg(ds.map(d => d.blocks)).toFixed(1)} a day`);
	lines.push(`Rest      days under ${REST_ACTIVE_H}h active: ${ds.filter(d => d.activeMs < REST_ACTIVE_H * 3600_000).length} of ${n}`);
	return lines;
}

/** The report for each number of days, from one read of the messages (it is the slow part). */
export function reportTexts(ns: number[], now = Date.now()): string[][] {
	const from = (n: number) => localMidnight(now) - (n + 1) * DAY, all = readRows(from(Math.max(...ns)));
	return ns.map(n => renderReport({ mine: all.mine.filter(t => t >= from(n)), agent: all.agent.filter(t => t >= from(n)) }, n, now));
}
export const reportText = (n = 14, now = Date.now()) => renderReport(readRows(localMidnight(now) - (n + 1) * DAY), n, now).join("\n");
