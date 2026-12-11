/**
 * The strip's own line renderers (brook 2026-11-22): todo "now", the one work line, the 4u rows at a max width.
 * Style rule (brook: "remove ai slop like dot"): plain words and spaces, commas where text needs them; no decorative
 * glyphs, no "…": a cut ends at a word boundary with nothing added. Pure, so the /strip preview runs the same code.
 */
import { visibleWidth } from "@earendil-works/pi-tui";
import type { SubagentRow } from "../core/subagent-line.ts";
import { SUBAGENT_SPINNER_FRAMES } from "../core/subagent-line.ts";

/** Cut plain text to at most `max` columns at a word boundary, no glyph added (a single long word is cut hard). */
export function wordCut(text: string, max: number): string {
	const t = text.replace(/\s+/g, " ").replace(/\s*(…|\.\.\.)$/, "").trim();
	if (visibleWidth(t) <= max) return t;
	if (max <= 0) return "";
	let out = "";
	for (const w of t.split(" ")) { const next = out ? `${out} ${w}` : w; if (visibleWidth(next) > max) break; out = next; }
	if (out) return out.replace(/[,;:]$/, "");
	return hardCut(t, max);
}
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
/** The longest start of `t` that fits `max` columns (a wide char that would cross the edge is left out). */
function hardCut(t: string, max: number): string {
	let out = "";
	for (const { segment } of graphemes.segment(t)) { if (visibleWidth(out + segment) > max) break; out += segment; }
	return out;
}
/** The knob width capped by the pane width. */
export const capWidth = (pane: number, knob: number) => Math.max(1, Math.min(pane, knob));

type TodoLike = { done: number; total: number; now: string };
/** Todo "now": one line, `todo 3/9 now: <current item>`. */
export function todoNowLine(part: TodoLike, width: number): string {
	const head = `todo ${part.done}/${part.total}`;
	if (!part.now) return wordCut(head, width);
	const room = width - visibleWidth(head) - 6;
	return room >= 4 ? `${head} now: ${wordCut(part.now, room)}` : wordCut(head, width);
}

/** "anthropic/claude-opus-5-5" or "opus 5.5" -> "opus-5-5"; "gpt-6.1-sol" -> "sol"; else the id as is. */
function stripModel(model?: string): string {
	if (!model) return "";
	const id = model.slice(model.lastIndexOf("/") + 1).replace(/:\w+$/, "").trim();
	const fam = id.match(/\b(opus|sonnet|haiku|fable)[- ]?(\d+(?:[.-]\d{1,2})?)?/i);
	if (fam) return [fam[1]!.toLowerCase(), ...(fam[2] ? [fam[2].replace(/\./g, "-")] : [])].join("-");
	const gpt = id.match(/^gpt-[\d.]+-([a-z]+)$/i);
	return gpt ? gpt[1]!.toLowerCase() : id.replace(/\s+/g, "-");
}
const mins = (ms: number) => { const m = Math.floor(Math.max(0, ms) / 60000); return m >= 60 ? `${Math.floor(m / 60)}h${m % 60}m` : `${m}m`; };

/**
 * The one work line: `2 workers, 1 job  opus-5-5 Tonight's main goal, sol mlkit  9m`. Head = counts and the status text
 * (waits, jobs), then each running worker's model and short task, then the longest time used. Too wide: task words go
 * first (shortest kept last), never the model names or the time. A spinner frame leads it only while something is live.
 */
export function workLine(rows: readonly SubagentRow[], status: string | undefined, width: number, now = Date.now(), spin = true): string | undefined {
	const running = rows.filter(r => r.running !== false);
	if (!running.length && !status) return undefined;
	// The workers are counted by the head: the background status's own agent count goes ("1 background job + 2 agents running").
	const statusText = !running.length ? status : status?.replace(/\s*\+\s*\d+ agents?\b/, "").replace(/\b\d+ agents?\s*\+\s*/, "").replace(/^\d+ agents? running,?\s*/, "").trim();
	const head = [running.length ? `${running.length} worker${running.length === 1 ? "" : "s"}` : "", statusText].filter(Boolean).join(", ");
	const oldest = Math.min(...running.map(r => r.startedAt ?? now));
	const time = running.length ? mins(now - oldest) : "";
	const lead = spin && (running.length || /^Waiting on /.test(statusText ?? "")) ? `${SUBAGENT_SPINNER_FRAMES[0]} ` : "";
	const models = running.map(r => stripModel(r.model) || r.agent);
	const tasks = running.map(r => r.task.replace(/\s*(…|\.\.\.)$/, ""));
	const build = (room: number[]) => {
		const items = models.map((m, i) => [m, room[i] ? wordCut(tasks[i], room[i]) : ""].filter(Boolean).join(" ")).join(", ");
		return [lead + head, items, time].filter(Boolean).join("  ");
	};
	let room = tasks.map(t => visibleWidth(t));
	let line = build(room);
	while (visibleWidth(line) > width && room.some(r => r > 0)) {
		const i = room.indexOf(Math.max(...room));
		room[i] = room[i] > 8 ? room[i] - 4 : 0;
		line = build(room);
	}
	if (visibleWidth(line) <= width) return line;
	// Still too wide: the head shortens to the count, then plain cut keeps the start.
	const short = [lead + (running.length ? `${running.length} worker${running.length === 1 ? "" : "s"}` : wordCut(head, width)), models.join(", "), time].filter(Boolean).join("  ");
	return visibleWidth(short) <= width ? short : wordCut(short, width);
}
