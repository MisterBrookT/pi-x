// brook 11-15: "use it as some log, like to see what messages come in, how they filtered, which dropped, which in, how
// updated, so that i can know how to iterate". The 4u feed page is this log: one row per judged batch, newest first,
// with what 4u did after. brook 11-20 minimal model: rows are foryou.db messages grouped by round and chat, errors come
// from rounds.errors; brook's feedback ("should have passed" / "noise") is messages.feedback, and the round prompt reads it.
import { batchKey, batches } from "./filtered.ts";
import { db, getItem, setFeedback } from "./db.ts";

export type LogKind = "passed" | "model" | "rule" | "error";
export interface LogMsg { sender: string; time?: string; text?: string }
/** What 4u did with a batch. exact = the daemon wrote the card id; otherwise the first card from that chat until its next batch. */
export interface LogAct { id: string; title: string; did: "new" | "updated" | "removed"; exact: boolean }
export interface LogRow { id: string; at: string; source: string; sourceKey: string; kind: LogKind; why: string; count: number; msgs: LogMsg[]; acts: LogAct[]; feedback?: "should-pass" | "noise"; group?: { id: string; at: string; source: string; count: number }[] }
export interface LogStats { in: number; batches: number; passed: number; model: number; rule: number; cards: number; errors: number }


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

/** Feedback per batch id. */
export function readFeedback(dir?: string): Map<string, "should-pass" | "noise"> {
	return new Map(batches(dir).filter(b => b.feedback === "should-pass" || b.feedback === "noise").map(b => [b.id, b.feedback as "should-pass" | "noise"]));
}

/** Record brook's feedback on one batch (its messages); the round prompt reads it later (feedbackForPrompt). */
export function addFeedback(batch: string, label: "should-pass" | "noise", dir?: string): { ok: boolean } {
	const k = batchKey(batch);
	return { ok: Number.isFinite(k.round) && setFeedback(k.round, k.sourceKey, label, dir) > 0 };
}

/** brook's recent feedback (this chat first), as lines for the round prompt. Empty when none. */
export function feedbackForPrompt(sourceKey: string, dir?: string, max = 6): string {
	const all = batches(dir).filter(b => b.feedback).reverse();
	const here = all.filter(j => j.sourceKey === sourceKey), other = all.filter(j => j.sourceKey !== sourceKey);
	const pick = [...here.slice(-max), ...other.slice(-Math.max(0, max - here.length))].slice(-max);
	return pick.map(j => `- ${j.feedback === "noise" ? "Passed but was noise" : "Dropped but should have passed"} (${j.source}): ${j.msgs.slice(0, 3).map(m => `${m.sender}: ${m.text ?? ""}`.slice(0, 200)).join(" / ").slice(0, 240)}`).join("\n");
}

/** The log, newest first: one row per chat per round, plus one row per source error. */
export function filterLog(dir?: string, o: { limit?: number; group?: boolean; now?: number } = {}): { rows: LogRow[]; stats: LogStats } {
	const limit = o.limit ?? 300, now = o.now ?? Date.now(), dayAgo = new Date(now - 86_400_000).toISOString();
	const rows: (LogRow & { round: number })[] = batches(dir, 30, now).map(b => ({ id: b.id, round: b.round, at: b.at, source: b.source, sourceKey: b.sourceKey, kind: b.pass ? "passed" as const : "model" as const, why: b.why, count: b.count,
		msgs: b.msgs.slice(0, 8).map(m => ({ sender: m.sender, ...(m.time ? { time: m.time } : {}), text: readableText(m.text) })),
		acts: b.items.map(id => { const it = getItem(id, dir); return { id, title: it?.title ?? "", did: it?.status === "done" ? "removed" as const : "new" as const, exact: true }; }),
		...(b.feedback === "should-pass" || b.feedback === "noise" ? { feedback: b.feedback } : {}) }));
	for (const r of db(dir).prepare("SELECT id, started, errors FROM rounds WHERE started >= ? AND errors IS NOT NULL AND errors != '[]'").all(new Date(now - 30 * 86_400_000).toISOString()) as any[]) {
		let errs: { source: string; error: string }[] = []; try { errs = JSON.parse(r.errors); } catch { /* */ }
		for (const e of errs) rows.push({ id: `err-${r.id}-${e.source}`, round: r.id, at: r.started, source: e.source, sourceKey: "", kind: "error", why: shortError(e.error), count: 0, msgs: [], acts: [] });
	}
	rows.sort((a, b) => b.round - a.round || (a.kind === "error" ? 1 : 0) - (b.kind === "error" ? 1 : 0));
	const stats: LogStats = { in: 0, batches: 0, passed: 0, model: 0, rule: 0, cards: 0, errors: 0 };
	for (const r of rows) if (r.at >= dayAgo) { stats.batches++; stats.in += r.count; if (r.kind === "error") stats.errors++; else stats[r.kind]++; stats.cards += r.acts.length; }
	return { rows: rows.slice(0, limit).map(({ round: _r, ...x }) => x), stats };
}
