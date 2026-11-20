// brook 11-20: one round every 10 minutes is the only path. The daemon reads every source, then ONE model call sees
// all new messages plus every open item and answers add / merge / update / close. No fast lane, no per-chat filter,
// no separate judge, no keyword shortcut. Pure prompt/parse/apply here; IO (fetching, cursors) in daemon.ts.
import type { Msg } from "./proactive.ts";
import { closeItem, insertItem, mergeInto, openItems, saveMessages, setTitle, type DbItem } from "./db.ts";

export interface Batch { source: string; sourceKey: string; chat?: string; fresh: Msg[]; context: Msg[]; /** Docs comments: "do" rows. */ verb?: "do" }
export interface RoundVerdict {
	add: { title: string; source_key: string; who?: string; urgent?: boolean; msg_ids: string[] }[];
	merge: { item_id: string; msg_ids: string[]; title?: string; source_key?: string }[];
	update: { item_id: string; title: string }[];
	close: { item_id: string; why: string }[];
}

const fmt = (m: Msg) => `[${m.id}] ${m.time} ${m.sender}: ${m.text.replace(/\s+/g, " ").slice(0, 600)}`;

export function roundPrompt(o: { me: string; memory: string; batches: Batch[]; open: DbItem[]; now: string; feedback?: string }): string {
	return `You keep ${o.me}'s 4u list: the short list of things that need ${o.me}. It is ${o.now}.
Below: every new message from his chats and mail since the last round (grouped by chat), and every item open on his list now.
Decide, in one answer:
- add: a new item when a new message needs ${o.me} (asks or @mentions him, waits on him, replies to him, delivers what he asked for,
  sets a deadline or decision in his work). who = the person's short name; title = what they want in plain words without the name ("asks for the October CSV"), at most 80 chars.
  One item per thing; several messages about one thing = one item.
- merge: new messages that are about an item already open (same person and topic, even from another chat): give its item_id.
- update: an open item whose title should change (new facts).
- close: an open item that is done: ${o.me} replied or did it (his own messages count), the other person withdrew or solved it,
  or it is a duplicate. Give a short why.
Everything else is dropped: chit-chat, FYI that changes nothing, newsletters, receipts, login alerts, marketing, questions clearly
for someone else. Mail is rarely addressed to him by name; reviewer/PC duties, his advisor and lab, his school's offices and
deadlines are never noise. urgent = due today or someone blocked on him right now (almost always false).

About ${o.me} and the people here:
${o.memory.slice(0, 6000) || "(no memory)"}
${o.feedback ? `\nbrook corrected earlier calls; lean the same way:\n${o.feedback}\n` : ""}
Open items:
${o.open.map(i => `- ${i.id} [${i.source_key || i.source}] ${i.title}`).join("\n") || "(none)"}

New messages:
${o.batches.map(b => `## ${b.source} (source_key ${b.sourceKey}${b.chat ? `, ${b.chat} chat` : ""}${b.verb === "do" ? ", review comments: each open one is a task" : ""})
${b.context.length ? `Earlier (context only):\n${b.context.map(fmt).join("\n")}\nNew:\n` : ""}${b.fresh.map(fmt).join("\n")}`).join("\n\n")}

Reply with JSON only:
{"add":[{"title":"","source_key":"","who":"","urgent":false,"msg_ids":[""]}],"merge":[{"item_id":"","msg_ids":[""],"title":""}],"update":[{"item_id":"","title":""}],"close":[{"item_id":"","why":""}]}`;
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
		add: arr(v.add).filter((a: any) => s(a?.title, 200) && s(a?.source_key, 200)).slice(0, 12).map((a: any) => ({ title: s(a.title, 200), source_key: s(a.source_key, 200), ...(s(a.who, 30) ? { who: s(a.who, 30) } : {}), ...(a.urgent === true ? { urgent: true } : {}), msg_ids: ids(a.msg_ids) })),
		merge: arr(v.merge).filter((a: any) => s(a?.item_id, 40)).slice(0, 20).map((a: any) => ({ item_id: s(a.item_id, 40), msg_ids: ids(a.msg_ids), ...(s(a.title, 200) ? { title: s(a.title, 200) } : {}), ...(s(a.source_key, 200) ? { source_key: s(a.source_key, 200) } : {}) })),
		update: arr(v.update).filter((a: any) => s(a?.item_id, 40) && s(a?.title, 200)).slice(0, 20).map((a: any) => ({ item_id: s(a.item_id, 40), title: s(a.title, 200) })),
		close: arr(v.close).filter((a: any) => s(a?.item_id, 40)).slice(0, 30).map((a: any) => ({ item_id: s(a.item_id, 40), why: s(a.why, 200) || "done" })),
	};
}

/** Apply a verdict to the store and record every message with its verdict. Returns the counts for the round row. */
export function applyRound(v: RoundVerdict, batches: Batch[], round: number, dir?: string): { added: number; merged: number; closed: number; passed: number; dropped: number } {
	const open = new Set(openItems(dir).map(i => i.id)), keys = new Map(batches.map(b => [b.sourceKey, b]));
	const itemOf = new Map<string, string>(); // msg id -> item id
	let added = 0, merged = 0, closed = 0;
	for (const c of v.close) if (open.has(c.item_id) && closeItem(c.item_id, c.why, dir)) { closed++; open.delete(c.item_id); }
	for (const u of v.update) if (open.has(u.item_id)) setTitle(u.item_id, u.title, dir);
	for (const m of v.merge) if (open.has(m.item_id)) {
		const key = m.source_key && keys.has(m.source_key) ? m.source_key : batches.find(b => b.fresh.some(x => m.msg_ids.includes(x.id)))?.sourceKey;
		if (mergeInto(m.item_id, { sourceKey: key, refs: m.msg_ids, title: m.title }, dir)) { merged++; for (const id of m.msg_ids) itemOf.set(id, m.item_id); }
	}
	for (const a of v.add) {
		const b = keys.get(a.source_key) ?? batches.find(x => x.fresh.some(m => a.msg_ids.includes(m.id)));
		if (!b) continue;
		const it = insertItem({ title: a.title, source: b.source, sourceKey: b.sourceKey, who: a.who || b.source.split(":").slice(1).join(":").trim() || b.source, urgency: a.urgent ? 1 : 0, refs: a.msg_ids, verb: b.verb }, dir);
		added++; for (const id of a.msg_ids) itemOf.set(id, it.id);
	}
	const rows = batches.flatMap(b => b.fresh.map(m => ({ id: m.id, source: b.source, sourceKey: b.sourceKey, time: m.time, sender: m.sender, text: m.text, verdict: itemOf.has(m.id) ? "pass" : "drop", itemId: itemOf.get(m.id) })));
	saveMessages(rows, round, dir);
	const passed = rows.filter(r => r.verdict === "pass").length;
	return { added, merged, closed, passed, dropped: rows.length - passed };
}
