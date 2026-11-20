// brook 11-20: one round every 10 minutes is the only path. The daemon reads every source, then ONE model call sees
// all new messages plus every open item and answers add / merge / update / close. No fast lane, no per-chat filter,
// no separate judge, no keyword shortcut. Pure prompt/parse/apply here; IO (fetching, cursors) in daemon.ts.
import type { Msg } from "./proactive.ts";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { paths } from "./proactive.ts";
import { closeItem, insertItem, mergeInto, openItems, saveMessages, setExpires, setTitle, type DbItem } from "./db.ts";

export interface Batch { source: string; sourceKey: string; chat?: string; fresh: Msg[]; context: Msg[]; /** Docs comments: "do" rows. */ verb?: "do" }
export interface RoundVerdict {
	add: { title: string; source_key: string; who?: string; urgent?: boolean; msg_ids: string[]; expires?: string }[];
	merge: { item_id: string; msg_ids: string[]; title?: string; source_key?: string; expires?: string }[];
	update: { item_id: string; title?: string; expires?: string }[];
	close: { item_id: string; why: string }[];
}

const fmt = (m: Msg) => `[${m.id}] ${m.time} ${m.sender}: ${m.text.replace(/\s+/g, " ").slice(0, 600)}`;

// brook 11-20: the round prompt is hand-edited markdown at ~/.pix/proactive/prompt.md (seeded with this text when
// missing, read every round). Placeholders: {{me}} {{now}} {{memory}} {{feedback}} {{history}} {{open}} {{messages}}.
export const DEFAULT_PROMPT = `You keep {{me}}'s 4u list: the short list of things that need {{me}} personally. It is {{now}}.
Below: every new message from his chats and mail since the last round (grouped by chat), every item open on his list now
(with its age, when it expires and its last messages), and the items he recently closed.

Decide, in one answer:
- add: a new item when a new message needs {{me}} himself: it asks or @mentions him by name, waits on his answer or decision,
  replies to something he asked, or sets a deadline in his own work. who = the person's short name; title = what they want in
  plain words without the name, at most 80 chars. One item per thing; several messages about one thing = one item.
- merge: new messages about an item already open (same person and topic, even from another chat): give its item_id.
- update: an open item whose title or expiry should change (new facts).
- close: an open item that is done or no longer matters: {{me}} replied or did it (his own messages count), the other person
  withdrew or solved it, its moment has passed, or it is a duplicate. Give a short why.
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
Recently closed (newest first; why it closed, then the title):
{{history}}

Open items:
{{open}}

New messages:
{{messages}}

Reply with JSON only:
{"add":[{"title":"","source_key":"","who":"","urgent":false,"expires":"","msg_ids":[""]}],"merge":[{"item_id":"","msg_ids":[""],"title":"","expires":""}],"update":[{"item_id":"","title":"","expires":""}],"close":[{"item_id":"","why":""}]}
`;

export const promptPath = (dir?: string) => join(paths(dir).dir, "prompt.md");
/** prompt.md, created with DEFAULT_PROMPT if missing. */
export function readPromptTemplate(dir?: string): string {
	const p = promptPath(dir);
	if (!existsSync(p)) { mkdirSync(paths(dir).dir, { recursive: true }); writeFileSync(p, DEFAULT_PROMPT); }
	try { return readFileSync(p, "utf8") || DEFAULT_PROMPT; } catch { return DEFAULT_PROMPT; }
}
export const promptHash = (template: string) => createHash("sha256").update(template).digest("hex").slice(0, 12);

const ageOf = (iso: string, nowMs: number) => { const m = Math.max(0, Math.round((nowMs - Date.parse(iso)) / 60_000)); return m < 60 ? `${m} min` : m < 2880 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} d`; };

export interface PromptInput { me: string; memory: string; batches: Batch[]; open: DbItem[]; now: string; feedback?: string; template?: string; closed?: DbItem[];
	/** Last messages of an open item (default: none). */ lastMsgs?: (id: string) => { time: string; sender: string; text: string }[]; nowMs?: number }
export function roundPrompt(o: PromptInput): string {
	const nowMs = o.nowMs ?? Date.now(), short = (t: string) => t.replace(/\s+/g, " ").slice(0, 200);
	const open = o.open.map(i => [`- ${i.id} [${i.source_key || i.source}] ${i.who ? `${i.who}: ` : ""}${i.title} (age ${ageOf(i.created, nowMs)}, expires ${i.expires || "never"})`,
		...(o.lastMsgs?.(i.id) ?? []).map(m => `    ${m.time} ${m.sender}: ${short(m.text)}`)].join("\n")).join("\n") || "(none)";
	const history = (o.closed ?? []).map(i => `- [${i.closed_why}] ${i.who ? `${i.who}: ` : ""}${i.title}`).join("\n") || "(none)";
	const messages = o.batches.map(b => `## ${b.source} (source_key ${b.sourceKey}${b.chat ? `, ${b.chat} chat` : ""}${b.verb === "do" ? ", review comments: each open one is a task" : ""})
${b.context.length ? `Earlier (context only):\n${b.context.map(fmt).join("\n")}\nNew:\n` : ""}${b.fresh.map(fmt).join("\n")}`).join("\n\n");
	const vars: Record<string, string> = { me: o.me, now: o.now, memory: o.memory.slice(0, 6000) || "(no memory)", feedback: o.feedback ? `\n${o.me} corrected earlier calls; lean the same way:\n${o.feedback}\n` : "", history, open, messages };
	return (o.template ?? DEFAULT_PROMPT).replace(/\{\{(\w+)\}\}/g, (m, k) => k in vars ? vars[k] : m);
}

/** An expiry the model gave: ISO, or "" (stays until done). Unparseable = undefined (not given). */
const exp = (x: unknown): string | undefined => { if (typeof x !== "string") return undefined; if (!x.trim()) return ""; const t = Date.parse(x); return Number.isNaN(t) ? undefined : new Date(t).toISOString(); };
/** Default for a chat-made item when the model gave none: 1 h after its last message. */
export function defaultExpires(msgs: Msg[], nowMs = Date.now()): string {
	const t = Math.max(...msgs.map(m => Date.parse(m.time.includes("T") || /Z|[+-]\d\d:?\d\d$/.test(m.time) ? m.time : m.time.replace(" ", "T"))).filter(n => !Number.isNaN(n)), -Infinity);
	return new Date((Number.isFinite(t) ? t : nowMs) + 3_600_000).toISOString();
}

const arr = (x: unknown) => Array.isArray(x) ? x : [];
const s = (x: unknown, n: number) => typeof x === "string" ? x.replace(/\s+/g, " ").trim().slice(0, n) : "";
export function parseRound(raw: string): RoundVerdict | undefined {
	const m = raw.match(/\{[\s\S]*\}/);
	if (!m) return undefined;
	let v: any; try { v = JSON.parse(m[0]); } catch { return undefined; }
	if (!v || typeof v !== "object") return undefined;
	const ids = (x: unknown) => arr(x).map(String).slice(0, 40);
	return {
		add: arr(v.add).filter((a: any) => s(a?.title, 200) && s(a?.source_key, 200)).slice(0, 12).map((a: any) => ({ title: s(a.title, 200), source_key: s(a.source_key, 200), ...(s(a.who, 30) ? { who: s(a.who, 30) } : {}), ...(a.urgent === true ? { urgent: true } : {}), ...(exp(a.expires) !== undefined ? { expires: exp(a.expires) } : {}), msg_ids: ids(a.msg_ids) })),
		merge: arr(v.merge).filter((a: any) => s(a?.item_id, 40)).slice(0, 20).map((a: any) => ({ item_id: s(a.item_id, 40), msg_ids: ids(a.msg_ids), ...(s(a.title, 200) ? { title: s(a.title, 200) } : {}), ...(s(a.source_key, 200) ? { source_key: s(a.source_key, 200) } : {}), ...(exp(a.expires) !== undefined ? { expires: exp(a.expires) } : {}) })),
		update: arr(v.update).filter((a: any) => s(a?.item_id, 40) && (s(a?.title, 200) || exp(a?.expires) !== undefined)).slice(0, 20).map((a: any) => ({ item_id: s(a.item_id, 40), ...(s(a.title, 200) ? { title: s(a.title, 200) } : {}), ...(exp(a.expires) !== undefined ? { expires: exp(a.expires) } : {}) })),
		close: arr(v.close).filter((a: any) => s(a?.item_id, 40)).slice(0, 30).map((a: any) => ({ item_id: s(a.item_id, 40), why: s(a.why, 200) || "done" })),
	};
}

/** Apply a verdict to the store and record every message with its verdict. Returns the counts for the round row. */
export function applyRound(v: RoundVerdict, batches: Batch[], round: number, dir?: string): { added: number; merged: number; closed: number; passed: number; dropped: number } {
	const open = new Set(openItems(dir).map(i => i.id)), keys = new Map(batches.map(b => [b.sourceKey, b]));
	const itemOf = new Map<string, string>(); // msg id -> item id
	let added = 0, merged = 0, closed = 0;
	for (const c of v.close) if (open.has(c.item_id) && closeItem(c.item_id, c.why, dir)) { closed++; open.delete(c.item_id); }
	for (const u of v.update) if (open.has(u.item_id)) { if (u.title) setTitle(u.item_id, u.title, dir); if (u.expires !== undefined) setExpires(u.item_id, u.expires, dir); }
	for (const m of v.merge) if (open.has(m.item_id)) {
		const key = m.source_key && keys.has(m.source_key) ? m.source_key : batches.find(b => b.fresh.some(x => m.msg_ids.includes(x.id)))?.sourceKey;
		if (mergeInto(m.item_id, { sourceKey: key, refs: m.msg_ids, title: m.title, ...(m.expires !== undefined ? { expires: m.expires } : {}) }, dir)) { merged++; for (const id of m.msg_ids) itemOf.set(id, m.item_id); }
	}
	for (const a of v.add) {
		const b = keys.get(a.source_key) ?? batches.find(x => x.fresh.some(m => a.msg_ids.includes(m.id)));
		if (!b) continue;
		const it = insertItem({ title: a.title, source: b.source, sourceKey: b.sourceKey, who: a.who || b.source.split(":").slice(1).join(":").trim() || b.source, urgency: a.urgent ? 1 : 0, refs: a.msg_ids, verb: b.verb,
			expires: a.expires ?? (b.verb === "do" ? "" : defaultExpires(b.fresh.filter(m => a.msg_ids.includes(m.id)).length ? b.fresh.filter(m => a.msg_ids.includes(m.id)) : b.fresh)) }, dir);
		added++; for (const id of a.msg_ids) itemOf.set(id, it.id);
	}
	const rows = batches.flatMap(b => b.fresh.map(m => ({ id: m.id, source: b.source, sourceKey: b.sourceKey, time: m.time, sender: m.sender, text: m.text, verdict: itemOf.has(m.id) ? "pass" : "drop", itemId: itemOf.get(m.id) })));
	saveMessages(rows, round, dir);
	const passed = rows.filter(r => r.verdict === "pass").length;
	return { added, merged, closed, passed, dropped: rows.length - passed };
}
