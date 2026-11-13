// brook 2026-11-12 ("All 5", but no age-based expiry): source fixes for the 4u list.
//  1. date-bound items close once their explicit due date has passed (never by age)
//  2. brook's reply to the same person in another channel marks the item
//  3. items made by 4u/sessions (no person's message) go to a backlog, not brook's list
//  4. meeting notes: only meetings with a todo for brook go on, to the filter
//  5. WeChat groups muted unless opted in (config wechatWorkGroups); 2 fetch errors in a row on one chat = one alert
import type { Item, Msg, Source } from "./proactive.ts";
import { defaultMeAliases, isMe } from "./proactive.ts";

/** 1. Today in Shanghai (YYYY-MM-DD); a due date before it has passed. */
export const shanghaiDay = (now = Date.now()) => new Date(now + 8 * 3_600_000).toISOString().slice(0, 10);
/** Open items whose explicit `due` date is before today. Items without a due date are never returned. */
export function pastDue<T extends Pick<Item, "status" | "due">>(items: T[], now = Date.now()): T[] {
	const today = shanghaiDay(now);
	return items.filter(i => (i.status === "pending" || i.status === "onit") && typeof i.due === "string" && /^\d{4}-\d{2}-\d{2}$/.test(i.due) && i.due < today);
}

/** 3. Made by 4u or a session, not from a person's message: no chat behind it and an internal source. */
const INTERNAL = /^(4u|for you|.*\bsession\b.*)$/i;
export function isBacklog(i: { source?: string; sourceKey?: string }): boolean {
	if (i.sourceKey) return false;  // a real chat, or a 4u card brook asked for (foryou:filter-review)
	return INTERNAL.test(String(i.source ?? "").trim());
}

/** 4. Meetings with at least one open todo for brook (⭐ marks todos naming him, see meetingNoteText). */
export function meetingsForBrook(fresh: Msg[]): Msg[] {
	return fresh.filter(m => /- \[ \] ⭐/.test(m.text));
}

/** 5. A WeChat group not opted in by name or id (config wechatWorkGroups) is muted by default. */
export const DEFAULT_WORK_GROUPS = ["Mango", "mango", "Kestrel", "新闻", "舆情", "VAI", "实验室", "课题组", "研究生", "可视化", "10000000007@chatroom", "10000000005@chatroom"];
export function wechatGroupMuted(src: Pick<Source, "kind" | "id" | "name" | "chat">, optIn: string[] = DEFAULT_WORK_GROUPS): boolean {
	if (src.kind !== "wechat" || src.chat !== "group") return false;
	const name = String(src.name ?? "").replace(/^WeChat:\s*/, "");
	return !optIn.some(p => p && (src.id === p || name.toLowerCase().includes(p.toLowerCase())));
}
/** 5. Fetch-error streaks per WeChat chat: alert once at the 2nd error in a row; a success resets. */
export function fetchStreak(streaks: Record<string, number>, chat: string, ok: boolean): { streaks: Record<string, number>; alert: boolean } {
	const n = ok ? 0 : (streaks[chat] ?? 0) + 1, next = { ...streaks };
	if (n) next[chat] = n; else delete next[chat];
	return { streaks: next, alert: n === 2 };
}

/** 2. Names per person from people.md: the "## Head (= alias)" line and "A = B" lines. */
export function peopleAliases(peopleMd: string): string[][] {
	return peopleMd.split(/^## /m).slice(1).map(sec => {
		const [head, ...body] = sec.split("\n");
		const names = new Set<string>();
		const add = (s: string) => { const t = s.replace(/[()（）]/g, " ").replace(/\s+/g, " ").trim(); if (t.length >= 2 && t.length <= 30) names.add(t); };
		add(head.split(/\s*[(（]/)[0]);
		for (const m of head.matchAll(/=\s*([^)）,，]+)/g)) add(m[1]);
		for (const l of body) for (const m of l.matchAll(/(?:^|[:：]\s)([^\s=:：,，]{2,20})\s*=\s*([^\s(（,，.。]{2,20})/g)) { add(m[1]); add(m[2]); }
		return [...names];
	}).filter(n => n.length);
}
/** The names a chat partner goes by: the chat name plus any people.md aliases that match it. */
export function namesFor(chatName: string, people: string[][]): string[] {
	const n = chatName.replace(/^[^:]+:\s*/, "").replace(/(老师|\s+\S*)$/, "").trim() || chatName;
	const hit = people.find(p => p.some(a => n.includes(a) || a.includes(n)));
	return [...new Set([n, ...(hit ?? [])])].filter(x => x.length >= 2);
}
/**
 * brook's own new message in a private chat with a person: open items about the same person from another chat
 * (by name or alias in the title, who or source) get a "replied" mark for 4u's review.
 */
export function crossReplies(o: { items: Item[]; src: Source; key: string; fresh: Msg[]; me: string; people: string[][] }): { id: string; replied: { channel: string; at: string; text: string } }[] {
	if (o.src.chat !== "private") return [];
	const mine = o.fresh.filter(m => isMe(m.sender, o.me, defaultMeAliases)).at(-1);
	if (!mine) return [];
	const names = namesFor(o.src.name, o.people);
	return o.items.filter(i => (i.status === "pending" || i.status === "onit") && i.sourceKey !== o.key && names.some(n => [i.title, i.who?.name, i.source].some(h => String(h ?? "").includes(n))))
		.map(i => ({ id: i.id, replied: { channel: o.src.name, at: mine.time, text: mine.text.replace(/\s+/g, " ").slice(0, 160) } }));
}

/**
 * brook 11-13: a row came up for a message in a WeChat 1:1 he was writing in himself, one minute after his reply.
 * He is in the exchange when one of his own messages is within EXCHANGE_S before the newest new message.
 */
export const EXCHANGE_S = 10 * 60;
const unix = (t: string, tzHours = 8) => { const m = t.match(/^(\d{4})-(\d\d)-(\d\d)[ T](\d\d):(\d\d)(?::(\d\d))?$/); return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] ?? 0)) / 1000 - tzHours * 3600 : Date.parse(t) / 1000 || 0; };
export function inExchange(o: { src: Pick<Source, "kind" | "chat">; msgs: Msg[]; fresh: Msg[]; me: string; tzHours?: number }): boolean {
	if (o.src.kind !== "wechat" || o.src.chat !== "private") return false;
	const last = unix(o.fresh.at(-1)?.time ?? "", o.tzHours);
	if (!last) return false;
	return o.msgs.some(m => isMe(m.sender, o.me, defaultMeAliases) && (t => t > 0 && t <= last && last - t <= EXCHANGE_S)(unix(m.time, o.tzHours)));
}
/** In such an exchange only an urgent pass (due today, or someone blocked on him) still raises a row. */
export function exchangeVerdict<V extends { pass: boolean; why: string; ids: string[]; urgent?: boolean }>(v: V, live: boolean): V {
	return live && v.pass && !v.urgent ? { ...v, pass: false, why: `brook is in this chat himself right now; not urgent (${v.why})`.slice(0, 200), ids: [] } : v;
}
