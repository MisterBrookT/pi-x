// brook 11-15: "use it as some log, like to see what messages come in, how they filtered, which dropped, which in, how
// updated, so that i can know how to iterate". The 4u feed page is this log: one row per judged batch, newest first,
// with what 4u did after. Data: judgments.jsonl (filter / error / acted lines) + inbox.jsonl (cards). brook's feedback
// ("should have passed" / "noise") goes to filter-feedback.jsonl, and the cheap filter reads the recent lines.
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { paths } from "./proactive.ts";
import { batchId } from "./filtered.ts";

export type LogKind = "passed" | "model" | "rule" | "error";
export interface LogMsg { sender: string; time?: string; text?: string }
/** What 4u did with a batch. exact = the daemon wrote the card id; otherwise the first card from that chat until its next batch. */
export interface LogAct { id: string; title: string; did: "new" | "updated" | "removed"; exact: boolean }
export interface LogRow { id: string; at: string; source: string; sourceKey: string; kind: LogKind; why: string; count: number; msgs: LogMsg[]; acts: LogAct[]; feedback?: "should-pass" | "noise"; group?: { id: string; at: string; source: string; count: number }[] }
export interface LogStats { in: number; batches: number; passed: number; model: number; rule: number; cards: number; errors: number }

export const feedbackFile = (dir?: string) => join(paths(dir).dir, "filter-feedback.jsonl");

/** Rule drops are decided before the model (config or brook's chat rules), so they read differently from model drops. */
const RULE = /work list|always (mute|show) this chat|meeting notes: no todo|pass list|brook replied here/i;

/** Message text as a person reads it: WeChat link cards (appmsg XML) as "[link] title - des", Feishu card markup as plain text. */
export function readableText(t: unknown): string {
	let s = String(t ?? "");
	if (/<appmsg[\s>]/.test(s)) {
		const pick = (tag: string) => (s.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`))?.[1] ?? "").replace(/<!\[CDATA\[|\]\]>/g, "").trim();
		s = `[link] ${[pick("title"), pick("des")].filter(Boolean).join(" - ")}`;
	}
	s = s.replace(/<card title="([^"]*)">/g, "[$1] ").replace(/<\/?[a-z][^>]*>/gi, "").replace(/\*\*/g, "").replace(/\[([^\]]+)\]\((https?:[^)]+)\)/g, "$1");
	return s.replace(/\s+/g, " ").trim().slice(0, 400);
}

/** The short form of an error line: "wechat-cli msg get_message failed", "model run killed". */
export function shortError(e: unknown): string {
	const s = String(e ?? "").split("\n")[0];
	const cmd = s.match(/^Command failed: (\S+(?: [a-z_-]+){0,2})/);
	if (cmd) return `${cmd[1]} failed`;
	if (/exited 143|SIGTERM/.test(s)) return "model run killed";
	return s.slice(0, 100);
}

const readLines = (f: string) => existsSync(f) ? readFileSync(f, "utf8").split("\n") : [];
const parse = (l: string) => { try { return JSON.parse(l); } catch { return undefined; } };

/** Feedback per batch id (last one wins). */
export function readFeedback(dir?: string): Map<string, "should-pass" | "noise"> {
	const m = new Map<string, "should-pass" | "noise">();
	for (const l of readLines(feedbackFile(dir))) { const j = parse(l); if (j?.batch && (j.label === "should-pass" || j.label === "noise")) m.set(j.batch, j.label); }
	return m;
}

/** Record brook's feedback on one batch; the filter reads it later (feedbackForPrompt). */
export function addFeedback(batch: string, label: "should-pass" | "noise", dir?: string): { ok: boolean } {
	const row = filterLog(dir, { limit: 5000, group: false }).rows.find(r => r.id === batch);
	if (!row) return { ok: false };
	const line = { at: new Date().toISOString(), batch, sourceKey: row.sourceKey, source: row.source, label, why: row.why, sample: row.msgs.slice(0, 3).map(m => `${m.sender}: ${m.text ?? ""}`.slice(0, 200)) };
	appendFileSync(feedbackFile(dir), JSON.stringify(line) + "\n");
	return { ok: true };
}

/** brook's recent feedback for this chat (and a few elsewhere), as lines for the filter prompt. Empty when none. */
export function feedbackForPrompt(sourceKey: string, dir?: string, max = 6): string {
	const all = readLines(feedbackFile(dir)).map(parse).filter(j => j?.label);
	const here = all.filter(j => j.sourceKey === sourceKey), other = all.filter(j => j.sourceKey !== sourceKey);
	const pick = [...here.slice(-max), ...other.slice(-Math.max(0, max - here.length))].slice(-max);
	return pick.map(j => `- ${j.label === "noise" ? "Passed but was noise" : "Dropped but should have passed"} (${j.source}): ${(j.sample ?? []).join(" / ").slice(0, 240)}`).join("\n");
}

const judgeActed = (v: any) => !!(v?.alerts?.length || v?.update?.length || v?.close?.length);
const kindOf = (j: any): LogKind => j.kind === "error" || j.error ? "error" : j.kind === "judge" ? (judgeActed(j.verdict) ? "passed" : "model") : j.verdict?.pass ? "passed" : RULE.test(String(j.verdict?.why ?? "")) ? "rule" : "model";

/** The log, newest first. Repeated rule drops in the same hour with the same reason fold into one row (brook 11-15). */
export function filterLog(dir?: string, o: { limit?: number; group?: boolean; now?: number } = {}): { rows: LogRow[]; stats: LogStats } {
	const limit = o.limit ?? 300, group = o.group ?? true, now = o.now ?? Date.now();
	const P = paths(dir), fb = readFeedback(dir);
	const items = new Map<string, any>();
	for (const l of readLines(P.inbox)) { const j = parse(l); if (j?.id) items.set(j.id, { ...items.get(j.id), ...j }); }
	const cards = [...items.values()].filter(i => i.title !== undefined);
	const lines = readLines(P.judgments).map(parse).filter(Boolean);
	// Exact links: "acted" lines the daemon writes after its own judge (batch time + card ids).
	const acted = new Map<string, LogAct[]>();
	for (const j of lines) if (j.kind === "acted" && j.batch) acted.set(j.batch, [...(acted.get(j.batch) ?? []), ...(j.cards ?? []).map((c: any) => ({ id: String(c.id), title: String(items.get(c.id)?.title ?? c.title ?? ""), did: c.did ?? "new", exact: true }))]);
	const batches = lines.filter(j => j.kind === "filter" || j.kind === "error" || j.kind === "judge" && !j.dry);
	const stats: LogStats = { in: 0, batches: 0, passed: 0, model: 0, rule: 0, cards: 0, errors: 0 };
	const dayAgo = new Date(now - 86_400_000).toISOString();
	for (const j of batches) if (String(j.at) >= dayAgo) { const k = kindOf(j); stats.batches += 1; stats.in += Array.isArray(j.fresh) ? j.fresh.length : 0; if (k === "error") stats.errors += 1; else stats[k] += 1; }
	stats.cards = cards.filter(c => String(c.at ?? "") >= dayAgo).length;
	// Next batch time per chat, so an inferred card belongs to one batch only.
	const nextAt = new Map<number, string>(), lastAt = new Map<string, string>();
	for (let i = batches.length - 1; i >= 0; i -= 1) { const k = String(batches[i].sourceKey ?? ""); nextAt.set(i, lastAt.get(k) ?? "9999"); lastAt.set(k, String(batches[i].at)); }
	const rows: LogRow[] = [];
	for (let i = batches.length - 1; i >= 0 && rows.length < limit; i -= 1) {
		const j = batches[i], kind = kindOf(j), at = String(j.at), sourceKey = String(j.sourceKey ?? "");
		const id = batchId({ at, sourceKey });
		const why = kind === "error" ? shortError(j.error) : j.kind === "judge" ? String(j.verdict?.alerts?.[0]?.title ?? (kind === "model" ? "judge: nothing for brook" : "judge updated a loop")).slice(0, 200) : String(j.verdict?.why ?? "").slice(0, 200);
		const fresh = Array.isArray(j.fresh) ? j.fresh : [];
		let acts = acted.get(at + "|" + sourceKey) ?? [];
		if (!acts.length && kind === "passed" && sourceKey) {
			const until = nextAt.get(i)!;
			acts = cards.filter(c => c.sourceKey === sourceKey && String(c.at ?? "") >= at && String(c.at ?? "") < until).slice(0, 3)
				.map(c => ({ id: String(c.id), title: String(c.title ?? ""), did: ["resolved", "dismissed", "done"].includes(c.status) ? "removed" as const : c.at_status && c.at_status !== c.at ? "updated" as const : "new" as const, exact: false }));
		}
		const row: LogRow = { id, at, source: String(j.source ?? ""), sourceKey, kind, why, count: fresh.length, msgs: fresh.slice(0, 8).map((m: any) => ({ sender: String(m.sender ?? ""), ...(m.time ? { time: String(m.time) } : {}), text: readableText(m.text) })), acts, ...(fb.has(id) ? { feedback: fb.get(id) } : {}) };
		const last = rows[rows.length - 1];
		if (group && kind === "rule" && last?.kind === "rule" && last.why === why && last.at.slice(0, 13) === at.slice(0, 13)) {
			last.group ??= [{ id: last.id, at: last.at, source: last.source, count: last.count }];
			last.group.push({ id, at, source: row.source, count: row.count });
			continue;
		}
		rows.push(row);
	}
	return { rows, stats };
}
