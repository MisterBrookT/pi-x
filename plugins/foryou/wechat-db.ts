/**
 * WeChat, read from msgsync's msg.db: one table, messages(source, chat_id, msg_id, chat, is_group, sender, ts, time, type, text).
 * Strictly read-only. Its path is the source's `file` (config foryou.sources[]), by default ~/data/msg/msg.db.
 */
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Cursor } from "./db.ts";
import type { Msg, Source } from "./proactive.ts";

const dbFile = (src: Source) => typeof src.file === "string" && src.file ? src.file.replace(/^~(?=\/)/, homedir()) : join(homedir(), "data", "msg", "msg.db");

function read<T>(src: Source, use: (d: DatabaseSync) => T): T {
	const file = dbFile(src);
	if (!existsSync(file)) throw new Error(`no msg.db at ${file} (msgsync writes it; another path: \`file\` of the WeChat source in config.json)`);
	const d = new DatabaseSync(file, { readOnly: true, timeout: 5000 });
	try { return use(d); } finally { d.close(); }
}

/** Every chat name, hopping through the index (source, chat, ts): a plain scan of the whole table takes seconds. */
const NAMES = `WITH RECURSIVE n(chat) AS (SELECT min(chat) FROM messages WHERE source='wechat'
	UNION ALL SELECT (SELECT min(chat) FROM messages WHERE source='wechat' AND chat > n.chat) FROM n WHERE n.chat IS NOT NULL)`;
const NOT_A_CHAT = /^gh_|holder$|^@|^notifymessage$/; // official accounts, folders, service notices

/** Time of the newest message of the last list read (ms); undefined when there was none. */
const wechatNewest: { at?: number } = {};

/** Chats with a message in the last `days` (default 2), newest first: at most `max` (30), without `exclude` (names or ids). */
export function wechatChats(src: Source, now = Date.now()): Source[] {
	wechatNewest.at = undefined;
	const since = Math.floor(now / 1000) - Number(src.days ?? 2) * 86_400, skip = new Set((src.exclude as string[] | undefined) ?? []);
	const rows = read(src, d => {
		const recent = d.prepare(`${NAMES} SELECT m.chat_id AS id, m.chat, m.is_group AS grp, max(m.ts) AS ts FROM n CROSS JOIN messages m INDEXED BY m_chat_ts
			ON m.source='wechat' AND m.chat=n.chat AND m.ts >= ? GROUP BY m.chat_id ORDER BY ts DESC`).all(since) as { id: string; chat: string; grp: number; ts: number }[];
		const newest = recent[0]?.ts ?? (d.prepare(`${NAMES} SELECT max((SELECT max(ts) FROM messages WHERE source='wechat' AND chat=n.chat)) AS ts FROM n`).get() as { ts: number | null }).ts;
		if (newest) wechatNewest.at = newest * 1000;
		return recent;
	});
	return rows.filter(r => !NOT_A_CHAT.test(r.id) && !skip.has(r.chat) && !skip.has(r.id)).slice(0, Number(src.max ?? 30))
		.map(r => ({ kind: "wechat", id: r.id, name: `WeChat: ${r.chat.trim() || r.id}`, chat: r.grp ? "group" as const : "private" as const, title: r.chat, ...(src.file ? { file: src.file } : {}), ...(src.me ? { me: src.me } : {}) }));
}

/** The newest `n` messages of one chat, oldest first. A system line ("... recalled a message") has no sender: nobody asks in it. */
export function wechatMessages(src: Source, n: number): Msg[] {
	// The name (known from the list) finds the chat through the index; the id keeps apart two chats with one name.
	const named = typeof src.title === "string";
	const rows = read(src, d => d.prepare(`SELECT msg_id, time, sender, type, text FROM messages WHERE source='wechat' AND chat_id=?${named ? " AND chat=?" : ""} ORDER BY ts DESC, CAST(msg_id AS INTEGER) DESC LIMIT ?`)
		.all(...(named ? [src.id, src.title as string, n] : [src.id, n])) as { msg_id: string; time: string; sender: string | null; type: string; text: string | null }[]);
	return rows.reverse().map(r => ({ id: r.msg_id, time: r.time, sender: r.type === "系统" ? "" : r.sender?.trim() || "?", text: (r.text ?? "").slice(0, 1500) }));
}

export const wechatHowToRead = (src: Source, refs: string[]) => `WeChat chat ${src.name} (${src.id}), read-only. Read with: \`sqlite3 -readonly '${dbFile(src).replace(/'/g, `'\\''`)}' "select msg_id, time, sender, text from messages where source='wechat' and chat_id='${src.id.replace(/[^\w@.-]/g, "")}' order by ts desc limit 50"\` (msg_id ${refs.join(",") || "n/a"}). Never send: brook replies in WeChat himself.`;

/** msgsync fills the db; when nothing new came for `hours`, 4u says so instead of looking fine. */
export function wechatStale(now = Date.now(), hours = 12): { text: string; since: string }[] {
	const { at } = wechatNewest;
	return at && now - at > hours * 3_600_000 ? [{ text: `WeChat: newest message in msg.db is ${Math.round((now - at) / 3_600_000)} h old (is msgsync running?)`, since: new Date(at).toISOString() }] : [];
}

const DAY = 86_400_000;
const localTime = (ms: number) => new Date(ms - new Date(ms).getTimezoneOffset() * 60_000).toISOString().slice(0, 16).replace("T", " ");
/**
 * Where reading a chat starts. `from` (ms) is one day before the first msg.db round: a cursor older than that (4u read no
 * WeChat from 12-15 on) starts there, so the gap is not replayed. A chat 4u never saw starts one day back, not at the last
 * round: msgsync can bring a message in after the round that follows it.
 */
export function wechatCursor(cur: Cursor, from: number, now = Date.now()): Cursor {
	const start = localTime(cur.id ? from : Math.max(from, now - DAY));
	return cur.id && (cur.time ?? "") >= start ? cur : { id: "0", time: start };
}
