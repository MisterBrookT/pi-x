// Weekly filter review (brook 11-08): at a weekday and time brook picks, one card shows what the message filter
// forwarded or dropped that week, chat by chat, with each chat's rule, so he keeps or changes each one.
// Schedule: knobs.json 4u.weeklyAt (default Sat 20:00, Shanghai; brook 11-09); filter-review.json keeps only last.
// The same card carries the open memory proposals (brook 11-09: "weekly filter review, together with memory").
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { knob, KNOBS, setKnob } from "../core/knobs.ts";
import { join } from "node:path";
import { paths } from "./proactive.ts";
import { filteredView, type ChatRule } from "./filtered.ts";

export const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const file = (dir?: string) => join(paths(dir).dir, "filter-review.json");
export interface ReviewSchedule { at?: string; last?: string; asked?: string }
export const readSchedule = (dir?: string): ReviewSchedule => { try { return JSON.parse(readFileSync(file(dir), "utf8")); } catch { return {}; } };
const save = (s: ReviewSchedule, dir?: string) => { const f = file(dir), t = `${f}.${process.pid}.tmp`; writeFileSync(t, JSON.stringify(s, null, 2)); renameSync(t, f); };

/** "Mon 09:00" (any case, Monday/mon). Returns the normal form or undefined. */
export function parseAt(s: string): string | undefined {
	const m = /^\s*([a-z]{3})[a-z]*\s+([01]?\d|2[0-3]):([0-5]\d)\s*$/i.exec(s);
	const d = m && DAYS.find(x => x.toLowerCase() === m[1].toLowerCase());
	return d ? `${d} ${m![2].padStart(2, "0")}:${m![3]}` : undefined;
}
export function setScheduleAt(at: string, _dir?: string): string | undefined {
	const n = parseAt(at); if (!n) return undefined;
	setKnob("4u.weeklyAt", n);
	return n;
}

const SH = 8 * 3_600_000, DAY = 86_400_000;
/** The latest scheduled moment (Shanghai, no DST) at or before now. */
export function lastSlot(at: string, now: number): number {
	const [d, hm] = at.split(" "), [h, m] = hm.split(":").map(Number), wd = DAYS.indexOf(d as typeof DAYS[number]);
	const local = now + SH, dayStart = Math.floor(local / DAY) * DAY, today = new Date(dayStart).getUTCDay();
	let t = dayStart - ((today - wd + 7) % 7) * DAY + (h * 60 + m) * 60_000;
	if (t > local) t -= 7 * DAY;
	return t - SH;
}
/** The time is knobs.json 4u.weeklyAt (brook 11-09); this file keeps only when it last ran. */
/** Due within 3 h after the slot only, so a restart never catches up a missed week late (brook 11-09: "never on restart"). */
export const reviewDue = (s: ReviewSchedule, now = Date.now(), at = knob("4u.weeklyAt")) => Date.parse(s.last ?? "0") < lastSlot(at, now) && now - lastSlot(at, now) < 3 * 3_600_000;
export const markReviewed = (dir?: string, now = Date.now()) => save({ ...readSchedule(dir), last: new Date(now).toISOString() }, dir);

export interface ChatWeek { source: string; sourceKey: string; passed: number; dropped: number; rule?: ChatRule }
/** Per chat over the last 7 days: batches forwarded (passed) and dropped, and its rule. Most dropped first. */
export function weekSummary(dir?: string, now = Date.now()): ChatWeek[] {
	const v = filteredView(dir, 5000), by = new Map<string, ChatWeek>();
	for (const b of v.batches) {
		if (now - Date.parse(b.at) > 7 * DAY) continue;
		const c = by.get(b.sourceKey) ?? { source: b.source, sourceKey: b.sourceKey, passed: 0, dropped: 0, ...(v.rules[b.sourceKey] ? { rule: v.rules[b.sourceKey] } : {}) };
		if (b.pass) c.passed++; else c.dropped++;
		by.set(b.sourceKey, c);
	}
	return [...by.values()].sort((a, b) => b.dropped + b.passed - a.dropped - a.passed);
}
const ruleName = (r?: ChatRule) => r === "show" ? "always show" : r === "mute" ? "always mute" : "filter decides";
export function weekText(w: ChatWeek[]): string {
	if (!w.length) return "Nothing went through the filter this week.";
	return w.slice(0, 30).map(c => `${c.source}: ${c.passed} forwarded, ${c.dropped} dropped (${ruleName(c.rule)})`).join("\n") + (w.length > 30 ? `\n+${w.length - 30} more chats` : "");
}

export interface ChatClosed { source: string; sourceKey: string; closed: number }
/** What brook closed with x in the last 7 days, per chat, most first (decisions.jsonl; brook 11-09: "he keeps dropping X from Y"). */
export function weekClosed(dir?: string, now = Date.now()): ChatClosed[] {
	const by = new Map<string, ChatClosed>();
	let raw = ""; try { raw = readFileSync(join(paths(dir).dir, "decisions.jsonl"), "utf8"); } catch {}
	for (const l of raw.split("\n")) { let e: any; try { e = JSON.parse(l); } catch { continue; }
		if (e?.action !== "close" || now - Date.parse(e.at) > 7 * DAY) continue;
		const k = String(e.sourceKey || e.source || "?"), c = by.get(k) ?? { source: String(e.source || k), sourceKey: k, closed: 0 }; c.closed++; by.set(k, c); }
	return [...by.values()].sort((a, b) => b.closed - a.closed);
}
export function closedText(c: ChatClosed[]): string {
	if (!c.length) return "Closed by brook: nothing this week.";
	return ["Closed by brook this week (mute a chat he keeps closing):", ...c.slice(0, 20).map(x => `${x.source}: closed ${x.closed}`)].join("\n");
}
export const DEFAULT_AT = KNOBS["4u.weeklyAt"].def;
export interface MemoryOpen { by: string; target: string; text: string }
/** The memory part of the weekly card: every open proposal, decided with Save / Don't save on the memory row. */
export function memoryText(m: MemoryOpen[]): string {
	if (!m.length) return "Memory: nothing waiting.";
	return [`Memory: ${m.length} change${m.length === 1 ? "" : "s"} waiting (Save / Don't save on the memory row):`, ...m.slice(0, 20).map(p => `${p.by}: ${p.target}, ${p.text.split("\n")[0]}`)].join("\n");
}
/** The weekly card (brook 11-09): (a) the filter, chat by chat, keep or change each rule; (b) the open memory proposals. */
export function weekCard(w: ChatWeek[], memory: MemoryOpen[] = [], closed: ChatClosed[] = [], cache = "") {
	const total = w.reduce((a, c) => ({ p: a.p + c.passed, d: a.d + c.dropped }), { p: 0, d: 0 });
	return {
		title: `Weekly review: ${total.p} forwarded, ${total.d} dropped${memory.length ? `, ${memory.length} memory change${memory.length === 1 ? "" : "s"}` : ""}`,
		why: `${w.length} chats. Keep or change each rule; Save or Don't save each memory change.`,
		source: "4u", sourceKey: "foryou:filter-review",
		prepared: `${weekText(w)}\n\n${closedText(closed)}\n\n${memoryText(memory)}${cache ? `\n\n${cache}` : ""}`,
		choices: [{ label: "Keep all rules", run: "here", prompt: "brook keeps every filter rule as it is. Close this loop." }, { label: "Change some", run: "discuss", prompt: "Go through the chats with brook one by one; for each, keep or set always show / always mute / filter decides (POST /api/foryou/filtered/rule or the Filtered page)." }],
	};
}
export const hasSchedule = (_dir?: string) => true;
