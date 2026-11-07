// Weekly filter review (brook 11-08): at a weekday and time brook picks, one card shows what the message filter
// forwarded or dropped that week, chat by chat, with each chat's rule, so he keeps or changes each one.
// Schedule: filter-review.json { at: "Mon 09:00" (Shanghai), last?: ISO }. No schedule yet: one card asks him when.
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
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
export function setScheduleAt(at: string, dir?: string): string | undefined {
	const n = parseAt(at); if (!n) return undefined;
	save({ ...readSchedule(dir), at: n }, dir);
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
export const reviewDue = (s: ReviewSchedule, now = Date.now()) => !!s.at && Date.parse(s.last ?? "0") < lastSlot(s.at, now) && now - lastSlot(s.at, now) < DAY;
export const markReviewed = (dir?: string, now = Date.now()) => save({ ...readSchedule(dir), last: new Date(now).toISOString() }, dir);
export const markAsked = (dir?: string, now = Date.now()) => save({ ...readSchedule(dir), asked: new Date(now).toISOString() }, dir);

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

const daemon = () => new URL("./daemon.ts", import.meta.url).pathname;
/** The card that asks brook when the weekly review should come. Each button tells For you the exact command. */
export function askCard() {
	const opt = (label: string, at: string) => ({ label, run: "here", prompt: `brook picked "${at}" for the weekly filter review. Run: node ${daemon()} filter-review-at "${at}" and close this loop.` });
	return {
		title: "When should the weekly filter review come?",
		why: "Once a week one card shows what the filter forwarded or dropped, chat by chat, so you keep or change each rule. Pick a day and time, or type one (e.g. Sun 20:00).",
		source: "For you", sourceKey: "foryou:filter-review",
		choices: [opt("Monday 09:00", "Mon 09:00"), opt("Friday 17:00", "Fri 17:00"), opt("Sunday 20:00", "Sun 20:00")],
	};
}
/** The weekly card: one row per chat, with its rule; Do opens the talk with For you, the phone's Filtered page changes rules. */
export function weekCard(w: ChatWeek[]) {
	const total = w.reduce((a, c) => ({ p: a.p + c.passed, d: a.d + c.dropped }), { p: 0, d: 0 });
	return {
		title: `Filter review: ${total.p} forwarded, ${total.d} dropped this week`,
		why: `${w.length} chats. Keep them, or change any rule here or on the Filtered page.`,
		source: "For you", sourceKey: "foryou:filter-review",
		prepared: weekText(w),
		choices: [{ label: "Keep all rules", run: "here", prompt: "brook keeps every filter rule as it is. Close this loop." }, { label: "Change some", run: "discuss", prompt: "Go through the chats with brook one by one; for each, keep or set always show / always mute / filter decides (POST /api/foryou/filtered/rule or the Filtered page)." }],
	};
}
export const hasSchedule = (dir?: string) => existsSync(file(dir)) && !!readSchedule(dir).at;
