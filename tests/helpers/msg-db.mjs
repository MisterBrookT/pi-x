// A made-up msg.db (msgsync's schema) for the 4u WeChat tests. Every name, id and text here is invented.
import { DatabaseSync } from "node:sqlite";

const two = n => String(n).padStart(2, "0");
/** Local "YYYY-MM-DD HH:MM", as msgsync writes it. */
export const localTime = ms => { const d = new Date(ms); return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`; };

/** rows: { chatId, id, chat, group?, sender?, at (ms), type?, text, source? } */
export function writeMsgDb(file, rows) {
	const d = new DatabaseSync(file);
	d.exec(`create table if not exists messages(source text, chat_id text, msg_id text, chat text, is_group int, sender text, ts int, time text, type text, text text, primary key(source, chat_id, msg_id));
		create index if not exists m_chat_ts on messages(source, chat, ts);`);
	const put = d.prepare("insert or replace into messages values(?,?,?,?,?,?,?,?,?,?)");
	for (const r of rows) put.run(r.source ?? "wechat", r.chatId, String(r.id), r.chat, r.group ? 1 : 0, r.sender ?? "", Math.floor(r.at / 1000), localTime(r.at), r.type ?? "文本", r.text);
	d.close();
	return file;
}
