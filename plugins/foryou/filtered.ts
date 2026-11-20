// Filtered: what each round did with each chat's new messages, so brook can see what was dropped, bring one back to
// 4u, and set a per-chat rule (always show / always mute). brook 11-20 minimal model: batches come from foryou.db
// messages (one batch = one chat in one round); rules live in config.json `rules` (sourceKey -> show|mute).
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { paths } from "./proactive.ts";
import { messagesSince, setFeedback } from "./db.ts";

export type ChatRule = "show" | "mute";
export interface FilteredMsg { id: string; sender: string; time?: string; text?: string }
export interface FilteredBatch { at: string; round: number; source: string; sourceKey: string; count: number; pass: boolean; why: string; msgs: FilteredMsg[]; rule?: ChatRule; broughtBack?: boolean; items: string[]; feedback?: string }

const readConfig = (dir?: string): Record<string, any> => { try { return JSON.parse(readFileSync(paths(dir).config, "utf8")); } catch { return {}; } };
export const readRules = (dir?: string): Record<string, ChatRule> => { const r = readConfig(dir).rules; return r && typeof r === "object" ? r : {}; };
/** Writes config.json `rules`, keeping every other key as brook wrote it. */
export function setRule(sourceKey: string, rule: ChatRule | "none", dir?: string): Record<string, ChatRule> {
	const c = readConfig(dir), r = { ...readRules(dir) };
	if (rule === "none") delete r[sourceKey]; else r[sourceKey] = rule;
	c.rules = r;
	const f = paths(dir).config, t = `${f}.${process.pid}.tmp`; writeFileSync(t, JSON.stringify(c, null, 2)); renameSync(t, f);
	return r;
}
export const isRule = (v: unknown): v is ChatRule | "none" => v === "show" || v === "mute" || v === "none";

/** The id of one batch: its round and chat. */
export const batchId = (b: { round: number; sourceKey: string }) => Buffer.from(`${b.round}|${b.sourceKey}`).toString("base64url");
const unId = (id: string) => { const [r, ...k] = Buffer.from(id, "base64url").toString("utf8").split("|"); return { round: Number(r), sourceKey: k.join("|") }; };

/** Every chat batch of the last `days` days, newest first. */
export function batches(dir?: string, days = 30, now = Date.now()): (FilteredBatch & { id: string })[] {
	const rules = readRules(dir), by = new Map<string, FilteredBatch & { id: string }>();
	for (const m of messagesSince(new Date(now - days * 86_400_000).toISOString(), dir)) {
		const id = batchId({ round: m.round, sourceKey: m.source_key });
		let b = by.get(id);
		if (!b) by.set(id, b = { id, at: m.at, round: m.round, source: m.source, sourceKey: m.source_key, count: 0, pass: false, why: "", msgs: [], items: [], ...(rules[m.source_key] ? { rule: rules[m.source_key] } : {}) });
		b.count++; b.msgs.push({ id: m.id, sender: m.sender, ...(m.time ? { time: m.time } : {}), ...(m.text ? { text: m.text.slice(0, 1500) } : {}) });
		if (m.verdict === "pass") { b.pass = true; if (m.item_id && !b.items.includes(m.item_id)) b.items.push(m.item_id); }
		if (m.feedback) { b.feedback = m.feedback; if (m.feedback === "should-pass") b.broughtBack = true; }
	}
	for (const b of by.values()) b.why = b.pass ? `round: ${b.items.length} item${b.items.length === 1 ? "" : "s"}` : "round: nothing for brook";
	return [...by.values()];
}
export function filteredView(dir?: string, limit = 200): { batches: (FilteredBatch & { id: string })[]; rules: Record<string, ChatRule> } {
	return { batches: batches(dir).slice(0, limit), rules: readRules(dir) };
}

/** The text sent to 4u when brook brings a dropped batch back (4u then decides, as for any pass). */
export function bringBackPrompt(b: FilteredBatch): string {
	const msgs = b.msgs.map(m => `  [${m.id}] ${m.time ?? ""} ${m.sender}: ${(m.text ?? "(text not kept; read it from the source)").replace(/\s+/g, " ")}`).join("\n");
	return `brook brought back a batch the round dropped. Treat it as passed: decide what, if anything, he should see or do.

### ${b.source} (source key ${b.sourceKey})
New (${b.count}):
${msgs}`;
}

/** Mark a batch as brought back (messages.feedback = should-pass) and return the prompt. */
export function bringBack(id: string, dir?: string): { prompt: string; batch: FilteredBatch } | undefined {
	const b = batches(dir).find(x => x.id === id);
	if (!b) return undefined;
	const k = unId(id); setFeedback(k.round, k.sourceKey, "should-pass", dir);
	return { prompt: bringBackPrompt(b), batch: b };
}
export { unId as batchKey };
