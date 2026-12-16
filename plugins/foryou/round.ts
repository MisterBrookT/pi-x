// brook 11-20: one round every 10 minutes is the only path. The daemon reads every source, then ONE model call sees
// all new messages plus every open item and answers add / merge / update / close. No fast lane, no per-chat filter,
// no separate judge, no keyword shortcut. Pure prompt/parse/apply here; IO (fetching, cursors) in daemon.ts.
import type { Msg } from "./proactive.ts";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { paths } from "./proactive.ts";
import { addPersonFromItem, touchPeople } from "./people.ts";
import { activeLines, closeItem, createLine, hasAskMessage, insertItem, lineId, mergeInto, mergeLines, openItems, retireLine, saveMessages, setExpires, setItemLine, setLineMemory, setTitle, sourceLine, setSourceLine, type DbItem, type Line, type LineOp } from "./db.ts";

export interface Batch { source: string; sourceKey: string; chat?: string; me?: string; fresh: Msg[]; context: Msg[]; /** Docs comments: "do" rows. */ verb?: "do"; /** The chat's line, if known. */ line?: string }
export interface RoundVerdict {
	add: { title: string; source_key: string; who?: string; urgent?: boolean; msg_ids: string[]; expires?: string; line?: string }[];
	merge: { item_id: string; msg_ids: string[]; title?: string; source_key?: string; expires?: string; line?: string }[];
	update: { item_id: string; title?: string; expires?: string; line?: string }[];
	close: { item_id: string; why: string }[];
	/** brook 11-20: line ops, applied mechanically before the item ops. */
	lines: ({ op: "create"; name: string; memory: string } | { op: "retire"; id: string; why: string } | { op: "merge"; from: string; into: string } | { op: "update_memory"; id: string; memory: string })[];
}

/** The round may maintain existing channel items, but only fresh asks can create new ones. */
const CHANNEL = /^(feishu|feishu-all|feishu-meeting|wechat|wechat-all|dingtalk|dingtalk-all|gmail|docs-comments|command):/;
export const isChannelItem = (i: Pick<DbItem, "source" | "source_key">) => i.source !== "health" && CHANNEL.test(i.source_key);

const fmt = (m: Msg) => `[${m.id}] ${m.time} ${m.sender}: ${m.text.replace(/\s+/g, " ").slice(0, 600)}`;

// brook 11-20: the round prompt is hand-edited markdown at ~/.phi/proactive/prompt.md (seeded with this text when
// missing, read every round). Placeholders: {{me}} {{now}} {{memory}} {{feedback}} {{history}} {{open}} {{messages}} {{lines}}.
export const DEFAULT_PROMPT = `You keep {{me}}'s 4u list: the short list of things that need {{me}} personally. It is {{now}}.
Below: every new message from his chats and mail since the last round (grouped by chat), every item open on his list now
(with its age, when it expires and its last messages), and the items he recently closed.

Decide, in one answer:
- add: a new item only when a new message asks {{me}} personally for an answer, action, or decision. who = the person's short name; title = what they want in
  plain words without the name, at most 80 chars. One item per thing; several messages about one thing = one item.
- merge: new messages about an item already open (same person and topic, even from another chat): give its item_id.
- update: an open item whose title or expiry should change (new facts).
- close: an open item that is done or no longer matters: {{me}} replied or did it (his own messages count), the other person
  withdrew or solved it, its moment has passed, or it is a duplicate. Give a short why.
- line: every item belongs to one of {{me}}'s lines (the kinds of his work, listed below). Give its line id on add,
  and on merge/update when it changes; an open item without a line gets one through update. Lines are yours to keep: create one when work fits none, merge two that are the
  same, retire one that has ended, and keep each line's memory (one short note on what it is) current.
- expires: for every add (and on merge/update when it changes), say when the item stops mattering, as an ISO time.
  Something tied to a moment (a meeting, a handover, a place to be) expires shortly after that moment; something with a
  deadline expires at the deadline; real work that stays until done gets "". When unsure, about 1 hour after the last message.

Everything else is dropped: chit-chat, FYI that changes nothing, newsletters, receipts, login alerts, marketing, and requests
addressed to a whole group or to someone else that do not name him. Learn from what he closed: the closed list shows what he
wanted (closed as done or replied) and what he did not (closed by him with "brook ×" or "brook: not mine").
urgent = due today or someone blocked on him right now (almost always false).

About {{me}} and the people here:
{{memory}}
{{feedback}}
Lines (id: name, open/closed items, memory):
{{lines}}

Recently closed (newest first; why it closed, then the title):
{{history}}

Open items:
{{open}}

New messages:
{{messages}}

Reply with JSON only:
{"add":[{"title":"","source_key":"","who":"","line":"","urgent":false,"expires":"","msg_ids":[""]}],"merge":[{"item_id":"","msg_ids":[""],"title":"","expires":""}],"update":[{"item_id":"","title":"","expires":""}],"close":[{"item_id":"","why":""}],
 "lines":[{"op":"create","name":"","memory":""},{"op":"retire","id":"","why":""},{"op":"merge","from":"","into":""},{"op":"update_memory","id":"","memory":""}]}
(merge and update may also carry "line". Leave out any list with nothing in it.)
`;

const promptPath = (dir?: string) => join(paths(dir).dir, "prompt.md");
/** prompt.md, created with DEFAULT_PROMPT if missing. */
export function readPromptTemplate(dir?: string): string {
	const p = promptPath(dir);
	if (!existsSync(p)) { mkdirSync(paths(dir).dir, { recursive: true }); writeFileSync(p, DEFAULT_PROMPT); }
	try { return readFileSync(p, "utf8") || DEFAULT_PROMPT; } catch { return DEFAULT_PROMPT; }
}
// This rule also applies to a hand-edited prompt.md.
const ADD_RULE = "An add needs a fresh message from a person that asks {{me}} personally for an answer, action, or decision. Cite that message in msg_ids. A mention alone, an automated notice, or a message from {{me}} does not qualify.";
const withAddRule = (template: string) => `${template.trimEnd()}\n\n${ADD_RULE}\n`;
export const promptHash = (template: string) => createHash("sha256").update(withAddRule(template)).digest("hex").slice(0, 12);

const ageOf = (iso: string, nowMs: number) => { const m = Math.max(0, Math.round((nowMs - Date.parse(iso)) / 60_000)); return m < 60 ? `${m} min` : m < 2880 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} d`; };

export interface PromptInput { me: string; memory: string; batches: Batch[]; open: DbItem[]; now: string; feedback?: string; template?: string; closed?: DbItem[];
	/** Last messages of an open item (default: none). */ lastMsgs?: (id: string) => { time: string; sender: string; text: string }[]; nowMs?: number;
	/** Active lines with counts (default: none). */ lines?: Line[];
	/** Closed items of one line, newest first: per open item, its line's closes are shown first. */ closedOfLine?: (line: string) => DbItem[] }
export function roundPrompt(o: PromptInput): string {
	const nowMs = o.nowMs ?? Date.now(), short = (t: string) => t.replace(/\s+/g, " ").slice(0, 200);
	const open = o.open.map(i => [`- ${i.id} [${i.source_key || i.source}]${i.line ? ` line ${i.line}` : ""} ${i.who ? `${i.who}: ` : ""}${i.title} (age ${ageOf(i.created, nowMs)}, expires ${i.expires || "never"})`,
		...(o.lastMsgs?.(i.id) ?? []).map(m => `    ${m.time} ${m.sender}: ${short(m.text)}`)].join("\n")).join("\n") || "(none)";
	// Memory per line: the closes of the lines that have open items come first (same line preferred), then the rest, newest first.
	const seen = new Set<string>(), closedList: DbItem[] = [];
	for (const l of [...new Set(o.open.map(i => i.line).filter(Boolean))]) for (const c of (o.closedOfLine?.(l) ?? []).slice(0, 5)) if (!seen.has(c.id)) { seen.add(c.id); closedList.push(c); }
	const cap = Math.max(30, closedList.length);
	for (const c of o.closed ?? []) if (!seen.has(c.id) && closedList.length < cap) { seen.add(c.id); closedList.push(c); }
	const history = closedList.map(i => `- [${i.closed_why}]${i.line ? ` (${i.line})` : ""} ${i.who ? `${i.who}: ` : ""}${i.title}`).join("\n") || "(none)";
	const lines = (o.lines ?? []).map(l => `- ${l.id}: ${l.name} (${l.open}/${l.closed})${l.memory ? ` ${short(l.memory)}` : ""}`).join("\n") || "(none)";
	const messages = o.batches.map(b => `## ${b.source} (source_key ${b.sourceKey}${b.line ? `, line ${b.line}` : ""}${b.chat ? `, ${b.chat} chat` : ""}${b.verb === "do" ? ", review comments: each open one is a task" : ""})
${b.context.length ? `Earlier (context only):\n${b.context.map(fmt).join("\n")}\nNew:\n` : ""}${b.fresh.map(fmt).join("\n")}`).join("\n\n");
	const vars: Record<string, string> = { me: o.me, now: o.now, memory: o.memory.slice(0, 6000) || "(no memory)", feedback: o.feedback ? `\n${o.me} corrected earlier calls; lean the same way:\n${o.feedback}\n` : "", history, open, messages, lines };
	return withAddRule(o.template ?? DEFAULT_PROMPT).replace(/\{\{(\w+)\}\}/g, (m, k) => k in vars ? vars[k] : m);
}

/** An expiry the model gave: ISO, or "" (stays until done). Unparseable = undefined (not given). */
const exp = (x: unknown): string | undefined => { if (typeof x !== "string") return undefined; if (!x.trim()) return ""; const t = Date.parse(x); return Number.isNaN(t) ? undefined : new Date(t).toISOString(); };
/** Default for a chat-made item when the model gave none: 1 h after its last message. */
function defaultExpires(msgs: Msg[], nowMs = Date.now()): string {
	const t = Math.max(...msgs.map(m => Date.parse(m.time.includes("T") || /Z|[+-]\d\d:?\d\d$/.test(m.time) ? m.time : m.time.replace(" ", "T"))).filter(n => !Number.isNaN(n)), -Infinity);
	return new Date((Number.isFinite(t) ? t : nowMs) + 3_600_000).toISOString();
}

const arr = (x: unknown) => Array.isArray(x) ? x : [];
const s = (x: unknown, n: number) => typeof x === "string" ? x.replace(/\s+/g, " ").trim().slice(0, n) : "";
/** The reply's JSON object: a fenced block, or the outermost {...}; trailing prose and a second object are tolerated. */
function jsonOf(raw: string): any {
	const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/)?.[1];
	for (const t of [fenced, raw].filter((x): x is string => !!x)) {
		const a = t.indexOf("{");
		if (a < 0) continue;
		for (let b = t.lastIndexOf("}"); b > a; b = t.lastIndexOf("}", b - 1)) { try { const v = JSON.parse(t.slice(a, b + 1)); if (v && typeof v === "object") return v; } catch { /* shorter */ } }
	}
	return undefined;
}
export function parseRound(raw: string): RoundVerdict | undefined {
	const v = jsonOf(raw);
	if (!v) return undefined;
	const ln = (a: any) => s(a?.line, 40) ? { line: s(a.line, 40) } : {};
	const ids = (x: unknown) => arr(x).map(String).slice(0, 40);
	return {
		add: arr(v.add).filter((a: any) => s(a?.title, 200) && s(a?.source_key, 200)).slice(0, 12).map((a: any) => ({ title: s(a.title, 200), source_key: s(a.source_key, 200), ...(s(a.who, 30) ? { who: s(a.who, 30) } : {}), ...(a.urgent === true ? { urgent: true } : {}), ...(exp(a.expires) !== undefined ? { expires: exp(a.expires) } : {}), msg_ids: ids(a.msg_ids), ...ln(a) })),
		merge: arr(v.merge).filter((a: any) => s(a?.item_id, 40)).slice(0, 20).map((a: any) => ({ item_id: s(a.item_id, 40), msg_ids: ids(a.msg_ids), ...(s(a.title, 200) ? { title: s(a.title, 200) } : {}), ...(s(a.source_key, 200) ? { source_key: s(a.source_key, 200) } : {}), ...(exp(a.expires) !== undefined ? { expires: exp(a.expires) } : {}), ...ln(a) })),
		update: arr(v.update).filter((a: any) => s(a?.item_id, 40) && (s(a?.title, 200) || exp(a?.expires) !== undefined || s(a?.line, 40))).slice(0, 20).map((a: any) => ({ item_id: s(a.item_id, 40), ...(s(a.title, 200) ? { title: s(a.title, 200) } : {}), ...(exp(a.expires) !== undefined ? { expires: exp(a.expires) } : {}), ...ln(a) })),
		close: arr(v.close).filter((a: any) => s(a?.item_id, 40)).slice(0, 30).map((a: any) => ({ item_id: s(a.item_id, 40), why: s(a.why, 200) || "done" })),
		lines: arr(v.lines).slice(0, 10).flatMap((a: any): RoundVerdict["lines"] => {
			const op = s(a?.op, 20);
			if (op === "create" && s(a.name, 40)) return [{ op, name: s(a.name, 40), memory: s(a.memory, 600) }];
			if (op === "retire" && s(a.id, 40)) return [{ op, id: s(a.id, 40), why: s(a.why, 200) }];
			if (op === "merge" && s(a.from, 40) && s(a.into, 40)) return [{ op, from: s(a.from, 40), into: s(a.into, 40) }];
			if (op === "update_memory" && s(a.id, 40) && s(a.memory, 600)) return [{ op, id: s(a.id, 40), memory: s(a.memory, 600) }];
			return [];
		}),
	};
}

/** Apply a verdict to the store and record every message with its verdict. Returns the counts for the round row. */
export function applyRound(v: RoundVerdict, batches: Batch[], round: number, dir?: string, me = "brook"): { added: number; merged: number; closed: number; passed: number; dropped: number; lineOps: LineOp[] } {
	// Line ops first so a new line can be used by this round's items.
	const lineOps: LineOp[] = [];
	for (const o of v.lines ?? []) {
		const r = o.op === "create" ? createLine(o.name, o.memory, dir) : o.op === "retire" ? retireLine(lineId(o.id, dir), o.why, dir)
			: o.op === "merge" ? mergeLines(lineId(o.from, dir), lineId(o.into, dir), dir) : setLineMemory(lineId(o.id, dir), o.memory, dir);
		if (r) lineOps.push(r);
	}
	const setLine = (id: string, ref?: string) => { const l = lineId(ref, dir); if (l) setItemLine(id, l, dir); };
	const open = new Set(openItems(dir).filter(isChannelItem).map(i => i.id)), keys = new Map(batches.map(b => [b.sourceKey, b]));
	const itemOf = new Map<string, string>(); // msg id -> item id
	let added = 0, merged = 0, closed = 0;
	for (const c of v.close) if (open.has(c.item_id) && closeItem(c.item_id, c.why, dir)) { closed++; open.delete(c.item_id); }
	for (const u of v.update) if (open.has(u.item_id)) { if (u.title) setTitle(u.item_id, u.title, dir); if (u.expires !== undefined) setExpires(u.item_id, u.expires, dir); setLine(u.item_id, u.line); }
	for (const m of v.merge) if (open.has(m.item_id)) {
		const key = m.source_key && keys.has(m.source_key) ? m.source_key : batches.find(b => b.fresh.some(x => m.msg_ids.includes(x.id)))?.sourceKey;
		if (mergeInto(m.item_id, { sourceKey: key, refs: m.msg_ids, title: m.title, ...(m.expires !== undefined ? { expires: m.expires } : {}) }, dir)) { merged++; setLine(m.item_id, m.line); for (const id of m.msg_ids) itemOf.set(id, m.item_id); }
	}
	for (const a of v.add) {
		const b = keys.get(a.source_key);
		const self = b?.me ?? me;
		if (!b || !hasAskMessage(b.sourceKey, a.msg_ids, b.fresh, self)) continue;
		const it = insertItem({ title: a.title, source: b.source, sourceKey: b.sourceKey, who: a.who || b.source.split(":").slice(1).join(":").trim() || b.source, urgency: a.urgent ? 1 : 0, refs: a.msg_ids, verb: b.verb,
			line: lineId(a.line, dir) || lineId(b.line ?? sourceLine(b.sourceKey, dir), dir), expires: a.expires ?? (b.verb === "do" ? "" : defaultExpires(b.fresh.filter(m => a.msg_ids.includes(m.id)).length ? b.fresh.filter(m => a.msg_ids.includes(m.id)) : b.fresh)) }, dir, { kind: "message", fresh: b.fresh, me: self });
		if (it.line && !sourceLine(b.sourceKey, dir)) setSourceLine(b.sourceKey, it.line, dir);
		added++; for (const id of a.msg_ids) itemOf.set(id, it.id);
		// brook 12-01: someone new who needs brook becomes a person (no approval).
		if (a.who) addPersonFromItem(a.who, b, a.title, dir, (b.fresh.find(m => a.msg_ids.includes(m.id)) ?? b.fresh.at(-1))?.time); // last_at = the message day, not today
	}
	// brook 12-01: every known person among the new messages gets their last connection updated.
	touchPeople(batches, dir);
	const rows = batches.flatMap(b => b.fresh.map(m => ({ id: m.id, source: b.source, sourceKey: b.sourceKey, time: m.time, sender: m.sender, text: m.text, verdict: itemOf.has(m.id) ? "pass" : "drop", itemId: itemOf.get(m.id) })));
	saveMessages(rows, round, dir);
	const passed = rows.filter(r => r.verdict === "pass").length;
	return { added, merged, closed, passed, dropped: rows.length - passed, lineOps };
}
