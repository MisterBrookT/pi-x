// usagekit: record token usage per session, model and turn, tagged by what woke the run, and report which triggers burn most.
// Recording only: nothing here changes coordination. Unknown stays "unknown"; missing counts stay absent, never 0.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export type Trigger = "user" | "hourly-review" | "filter-batch" | "wait-check" | "chat-note" | "watchdog" | "reload-resume" | "background-job" | "goal-wake" | "loop" | "foryou-note" | "unknown" | `custom:${string}`;

export interface TurnRecord {
	at: string; session: string; trigger: Trigger; provider: string; model: string; turn: number;
	input?: number; output?: number; cacheRead?: number; cacheWrite?: number; total?: number; cost?: number;
	account?: string; stop?: string; limited?: boolean;
	/** hop = the response only coordinated (no tools, or only chat/todo/question); work = it called any other tool. */
	part?: "hop" | "work";
}

/** Tools that only pass messages or bookkeeping between sessions: a response using only these is overhead, not work. */
export const COORDINATION_TOOLS = new Set(["chat", "todo", "question"]);
export function partOf(m: any): "hop" | "work" {
	const tools = (Array.isArray(m?.content) ? m.content : []).filter((c: any) => c?.type === "toolCall").map((c: any) => String(c.name));
	return tools.every((t: string) => COORDINATION_TOOLS.has(t)) ? "hop" : "work";
}

export const file = () => join(process.env.PIX_HOME ?? join(homedir(), ".pix"), "usage-turns.jsonl");

const CUSTOM: Record<string, Trigger> = {
	"pix-chat": "chat-note", "pix-chat-check": "wait-check", "pix-watchdog": "watchdog", "pix-resume": "reload-resume",
	"pix-background": "background-job", "pix-background-health": "background-job", "pix-goal-wake": "goal-wake", "pix-loop": "loop", "pix-foryou-note": "foryou-note",
};

/** What started a run: a custom message type, or a user prompt (text prefixes mark For you's automated prompts). */
export function classify(start: { messageType: "user"; prompt: string; source?: string } | { messageType: "custom"; customType: string }): Trigger {
	if (start.messageType === "custom") return CUSTOM[start.customType] ?? `custom:${start.customType}`;
	const p = start.prompt.trimStart();
	if (p.startsWith("[For you: hourly review")) return "hourly-review";
	if (p.startsWith("[For you: new messages")) return "filter-batch";
	if (p.startsWith("[For you:") || p.startsWith("[do] live ask")) return "foryou-note";
	// Only typed text (interactive, or the phone composer over rpc) counts as brook; extension-sent prompts stay unknown.
	return start.source === "interactive" || start.source === "rpc" ? "user" : "unknown";
}

const num = (v: unknown) => typeof v === "number" && Number.isFinite(v) ? v : undefined;

/** One record from an assistant message. Token fields the provider did not report are left out. */
export function fromMessage(m: any, o: { session: string; trigger: Trigger; turn: number; account?: string; at?: Date }): TurnRecord {
	const u = m?.usage ?? {};
	const r: TurnRecord = { at: (o.at ?? new Date()).toISOString(), session: o.session, trigger: o.trigger, provider: String(m?.provider ?? "unknown"), model: String(m?.model ?? "unknown"), turn: o.turn };
	for (const [k, v] of [["input", u.input], ["output", u.output], ["cacheRead", u.cacheRead], ["cacheWrite", u.cacheWrite], ["total", u.totalTokens], ["cost", u.cost?.total]] as const) { const n = num(v); if (n !== undefined) (r as any)[k] = n; }
	if (o.account) r.account = o.account;
	r.part = partOf(m);
	if (m?.stopReason) r.stop = String(m.stopReason);
	if (m?.stopReason === "error" && /\b429\b|rate.?limit|quota|usage limit/i.test(String(m?.errorMessage ?? ""))) r.limited = true;
	return r;
}

export function record(r: TurnRecord, path = file()): void {
	mkdirSync(dirname(path), { recursive: true });
	appendFileSync(path, JSON.stringify(r) + "\n");
}

export function read(path = file(), since = 0): TurnRecord[] {
	if (!existsSync(path)) return [];
	return readFileSync(path, "utf8").split("\n").filter(Boolean).flatMap(l => { try { return [JSON.parse(l) as TurnRecord]; } catch { return []; } }).filter(r => Date.parse(r.at) >= since);
}

export interface Row { key: string; turns: number; total: number; input: number; output: number; cacheRead: number; cacheWrite: number; unknownTurns: number; limited: number; share: number }

/** Totals grouped by a key (trigger, session, model, or account), heaviest first. Turns without counts are counted as unknown, not 0 tokens. */
export function summarize(rs: TurnRecord[], by: (r: TurnRecord) => string = r => r.trigger): Row[] {
	const m = new Map<string, Row>();
	for (const r of rs) {
		const k = by(r), row = m.get(k) ?? { key: k, turns: 0, total: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, unknownTurns: 0, limited: 0, share: 0 };
		row.turns++;
		if (r.total === undefined) row.unknownTurns++;
		else { row.total += r.total; row.input += r.input ?? 0; row.output += r.output ?? 0; row.cacheRead += r.cacheRead ?? 0; row.cacheWrite += r.cacheWrite ?? 0; }
		if (r.limited) row.limited++;
		m.set(k, row);
	}
	const all = [...m.values()], sum = all.reduce((n, r) => n + r.total, 0);
	for (const r of all) r.share = sum ? r.total / sum : 0;
	return all.sort((a, b) => b.total - a.total);
}

/** Per-account quota as last seen by accountkit (windows, resets, cooldown after 429). Read-only; absent fields stay absent. */
export function quotas(pixHome = process.env.PIX_HOME ?? join(homedir(), ".pix")): { id: string; left?: number; fiveHourResetsAt?: string; sevenDayResetsAt?: string; coolUntil?: string; checkedAt?: string }[] {
	let u: Record<string, any> = {};
	try { u = JSON.parse(readFileSync(join(pixHome, "accounts-usage.json"), "utf8")); } catch { return []; }
	return Object.entries(u).filter(([k]) => !k.startsWith("_")).map(([id, v]) => ({ id, ...(num(v?.left) !== undefined ? { left: v.left } : {}), ...(v?.fiveHourResetsAt ? { fiveHourResetsAt: v.fiveHourResetsAt } : {}), ...(v?.sevenDayResetsAt ? { sevenDayResetsAt: v.sevenDayResetsAt } : {}), ...(v?.coolUntil ? { coolUntil: new Date(v.coolUntil).toISOString() } : {}), ...(v?.checkedAt ? { checkedAt: new Date(v.checkedAt).toISOString() } : {}) }));
}

/**
 * Backfill from a Pi session log (jsonl entries). Each assistant message is charged to the last thing that woke the run:
 * a custom_message type, or a user message. Logs do not keep the input source, so a plain user message is
 * "user-or-extension" here (honest: typed by brook or sent by an extension; prefixed For you prompts are still exact).
 */
export function fromSessionLog(lines: string[], session: string): TurnRecord[] {
	const out: TurnRecord[] = [];
	let trigger: Trigger | "user-or-extension" = "unknown", turn = 0;
	for (const l of lines) {
		let e: any; try { e = JSON.parse(l); } catch { continue; }
		const at = e.timestamp ? new Date(e.timestamp) : undefined;
		if (e.type === "custom_message" && CUSTOM[e.customType]) { trigger = CUSTOM[e.customType]; turn = 0; continue; }
		if (e.type !== "message") continue;
		const m = e.message;
		if (m?.role === "user") {
			const text = typeof m.content === "string" ? m.content : (m.content ?? []).map((c: any) => c?.text ?? "").join("");
			const c = classify({ messageType: "user", prompt: text });
			trigger = c === "unknown" ? "user-or-extension" as Trigger : c; turn = 0;
		} else if (m?.role === "assistant") out.push(fromMessage(m, { session, trigger: trigger as Trigger, turn: turn++, at: at && !isNaN(+at) ? at : new Date(m.timestamp ?? 0) }));
	}
	return out;
}
