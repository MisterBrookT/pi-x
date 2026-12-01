// brook 12-01: the People store. One row per person brook deals with, in foryou.db `people` (+ `people_alias`, one row per
// other name or Feishu/WeChat id, indexed for 1000+ rows). 4u writes it directly, no Save / Don't save (brook: "no need to
// agree by me"). A round touches last_at / last_note of every known person it reads a message from, and adds a person when
// an item is made for someone new. The CLI is people-cli.ts; the phone People list reads GET /api/foryou/people.
import { db } from "./db.ts";
import { isMe, type Msg, type Source } from "./proactive.ts";

export interface Person { id: number; name: string; aliases: string[]; background: string; last_at: string; last_note: string; updated_at: string }
export interface PersonInput { name?: string; aliases?: string[]; background?: string; last_at?: string; last_note?: string }

const now = () => new Date().toISOString();
const clean = (s: unknown, n: number) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);
const row = (r: any): Person => ({ ...r, aliases: JSON.parse(r.aliases || "[]") });
const uniq = (list: string[], name: string) => [...new Set(list.map(a => clean(a, 120)).filter(a => a && a.toLowerCase() !== name.toLowerCase()))];

function setAliases(id: number, aliases: string[], dir?: string) {
	const d = db(dir);
	d.prepare("DELETE FROM people_alias WHERE person_id=?").run(id);
	for (const a of aliases) d.prepare("INSERT OR IGNORE INTO people_alias(alias, person_id) VALUES(?,?)").run(a, id);
}

export const listPeople = (dir?: string): Person[] => (db(dir).prepare("SELECT * FROM people ORDER BY (last_at = ''), last_at DESC, name").all() as any[]).map(row);

/** A person by exact name, alias or id (case-insensitive). */
export function getPerson(ref: string, dir?: string): Person | undefined {
	const r = clean(ref, 120);
	if (!r) return undefined;
	const d = db(dir);
	const hit = d.prepare("SELECT * FROM people WHERE name=? COLLATE NOCASE").get(r) ?? d.prepare("SELECT p.* FROM people p JOIN people_alias a ON a.person_id=p.id WHERE a.alias=? LIMIT 1").get(r);
	return hit ? row(hit) : undefined;
}

/** Add a person; an existing name or alias is updated instead (aliases merged). */
export function addPerson(p: PersonInput, dir?: string): Person | undefined {
	const name = clean(p.name, 80);
	if (!name) return undefined;
	const old = getPerson(name, dir);
	if (old) return updatePerson(old.name, { ...p, name: undefined, aliases: [...old.aliases, ...(p.aliases ?? [])] }, dir);
	const aliases = uniq(p.aliases ?? [], name);
	const r = db(dir).prepare("INSERT INTO people(name, aliases, background, last_at, last_note, updated_at) VALUES(?,?,?,?,?,?)")
		.run(name, JSON.stringify(aliases), clean(p.background, 600), clean(p.last_at, 40), clean(p.last_note, 200), now());
	setAliases(Number(r.lastInsertRowid), aliases, dir);
	return getPerson(name, dir);
}

/** Change fields of a person found by name or alias; given aliases replace the list. */
export function updatePerson(ref: string, p: PersonInput, dir?: string): Person | undefined {
	const old = getPerson(ref, dir);
	if (!old) return undefined;
	const name = clean(p.name, 80) || old.name;
	const aliases = uniq(p.aliases ?? old.aliases, name);
	db(dir).prepare("UPDATE people SET name=?, aliases=?, background=?, last_at=?, last_note=?, updated_at=? WHERE id=?").run(name, JSON.stringify(aliases),
		p.background !== undefined ? clean(p.background, 600) : old.background, p.last_at !== undefined ? clean(p.last_at, 40) : old.last_at,
		p.last_note !== undefined ? clean(p.last_note, 200) : old.last_note, now(), old.id);
	setAliases(old.id, aliases, dir);
	return getPerson(name, dir);
}

export function removePerson(ref: string, dir?: string): boolean {
	const old = getPerson(ref, dir);
	if (!old) return false;
	db(dir).prepare("DELETE FROM people WHERE id=?").run(old.id);
	db(dir).prepare("DELETE FROM people_alias WHERE person_id=?").run(old.id);
	return true;
}

/** Search: name, alias or background contains the text. */
export function findPeople(text: string, dir?: string, limit = 50): Person[] {
	const q = `%${clean(text, 120).replace(/[%_]/g, m => `\\${m}`)}%`;
	return (db(dir).prepare(`SELECT DISTINCT p.* FROM people p LEFT JOIN people_alias a ON a.person_id=p.id
		WHERE p.name LIKE ? ESCAPE '\\' OR a.alias LIKE ? ESCAPE '\\' OR p.background LIKE ? ESCAPE '\\' ORDER BY p.name LIMIT ?`).all(q, q, q, limit) as any[]).map(row);
}

/** Who a chat or a sender is: an id (Feishu ou_/oc_, WeChat wxid) first, then the exact name or alias, then a name inside a longer display name. */
export function matchPerson(o: { ids?: string[]; names?: string[] }, dir?: string): Person | undefined {
	for (const id of o.ids ?? []) { const p = id.trim().length >= 6 ? getPerson(id, dir) : undefined; if (p) return p; }
	const names = (o.names ?? []).map(n => clean(n, 120)).filter(n => n.length >= 2);
	for (const n of names) { const p = getPerson(n, dir); if (p) return p; }
	if (!names.length) return undefined;
	// A display name like "WeChat: 陈静" or "王小明 某大学": any known name of 2+ chars inside it.
	const all = db(dir).prepare("SELECT name AS n, id FROM people UNION ALL SELECT alias AS n, person_id AS id FROM people_alias").all() as { n: string; id: number }[];
	const hay = names.map(n => n.toLowerCase());
	const hit = all.filter(a => a.n.length >= 2 && hay.some(h => h.includes(a.n.toLowerCase()))).sort((a, b) => b.n.length - a.n.length)[0];
	return hit ? row(db(dir).prepare("SELECT * FROM people WHERE id=?").get(hit.id)) : undefined;
}

/** Every name a person goes by (for cross-channel matching). */
export const peopleNames = (dir?: string): string[][] => listPeople(dir).map(p => [p.name, ...p.aliases.filter(a => !/^(ou|oc|wxid)_/.test(a))]);

/** One person as the prompts show them. */
export const personText = (p: Person) => `${p.name}${p.aliases.length ? ` (also ${p.aliases.join(", ")})` : ""}: ${p.background || "(no background)"}${p.last_at ? ` Last: ${p.last_at} ${p.last_note}` : ""}`;

/** The person a chat is with (private chats: by the chat id, then the chat name), for the filter prompt's `person`. */
export function personForSource(source: Pick<Source, "id" | "name" | "chat">, dir?: string): Person | undefined {
	if (source.chat === "group") return undefined;
	return matchPerson({ ids: [String(source.id ?? "")], names: [String(source.name ?? "").replace(/^[^:]+:\s*/, "")] }, dir);
}

/** The people these messages touch (the chat's own person, senders, names in the text), at most `max`. */
export function relevantPeople(dir: string | undefined, o: { msgs: Msg[]; source?: Source; extra?: string }, max = 8): Person[] {
	const out = new Map<number, Person>();
	const own = o.source ? personForSource(o.source, dir) : undefined;
	if (own) out.set(own.id, own);
	const hay = [o.source?.name ?? "", o.extra ?? "", ...o.msgs.map(m => `${m.sender} ${m.text}`)].join("\n").toLowerCase();
	const all = db(dir).prepare("SELECT name AS n, id FROM people UNION ALL SELECT alias AS n, person_id AS id FROM people_alias").all() as { n: string; id: number }[];
	for (const a of all) if (out.size < max && a.n.length >= 2 && !out.has(a.id) && hay.includes(a.n.toLowerCase())) out.set(a.id, row(db(dir).prepare("SELECT * FROM people WHERE id=?").get(a.id)));
	return [...out.values()].slice(0, max);
}

const channelOf = (sourceKey: string) => ({ feishu: "Feishu", wechat: "WeChat", dingtalk: "DingTalk", gmail: "Gmail", imap: "Mail" } as Record<string, string>)[sourceKey.split(":")[0]] ?? sourceKey.split(":")[0];
const dayOf = (t: string) => { const m = t.match(/^\d{4}-\d\d-\d\d/); return m ? m[0] : now().slice(0, 10); };

/**
 * A round read these messages: every known person among them gets last_at (the message day) and last_note
 * ("<channel>: <what they said>"). A private chat is its person (id first); in a group each sender is matched by name.
 */
export function touchPeople(batches: { sourceKey: string; source: string; chat?: string; fresh: Msg[] }[], dir?: string, me = ""): string[] {
	const touched: string[] = [];
	for (const b of batches) {
		const id = b.sourceKey.slice(b.sourceKey.indexOf(":") + 1);
		for (const m of b.fresh) {
			if (isMe(m.sender, me)) continue;
			const p = (b.chat === "private" ? matchPerson({ ids: [id], names: [b.source.replace(/^[^:]+:\s*/, "")] }, dir) : undefined) ?? matchPerson({ names: [m.sender] }, dir);
			if (!p) continue;
			const at = dayOf(m.time);
			if (p.last_at > at) continue;
			updatePerson(p.name, { last_at: at, last_note: `${channelOf(b.sourceKey)}: ${clean(m.text, 120)}` }, dir);
			if (!touched.includes(p.name)) touched.push(p.name);
		}
	}
	return touched;
}

/** An item was made for `who` from this chat: someone new who matters becomes a person (the private chat id as an alias). */
export function addPersonFromItem(who: string, b: { sourceKey: string; source: string; chat?: string }, title: string, dir?: string, at = now()): Person | undefined {
	const name = clean(who, 80);
	if (name.length < 2 || isMe(name, "")) return undefined;
	const id = b.sourceKey.slice(b.sourceKey.indexOf(":") + 1);
	if (matchPerson({ ids: b.chat === "private" ? [id] : [], names: [name] }, dir)) return undefined;
	return addPerson({ name, aliases: b.chat === "private" && id.length >= 6 ? [id] : [], last_at: at.slice(0, 10), last_note: `${channelOf(b.sourceKey)}: ${clean(title, 120)}` }, dir);
}

/** A background with facts appended and texts removed, each fact once. */
function editBackground(bg: string, add: string[], remove: string[]): string {
	for (const r of remove) bg = bg.replace(clean(r, 600), "");
	for (const a of add) { const t = clean(a, 300).replace(/^[-*]\s*/, ""); if (t && !bg.includes(t)) bg = `${bg.trim()} ${/[.!?。]$/.test(t) ? t : `${t}.`}`; }
	return bg.replace(/\s+/g, " ").trim();
}

/** foryou remember target=person: written at once (brook 12-01). add = facts appended to the background, remove = text dropped from it. */
export function rememberPerson(p: { person?: string; aliases?: string[]; add?: string[]; remove?: string[] }, dir?: string): string {
	const name = clean(p.person, 80);
	if (!name) return "Nothing saved: target=person needs person=<name>.";
	const old = getPerson(name, dir);
	const background = editBackground(old?.background ?? "", p.add ?? [], p.remove ?? []);
	const aliases = [...(old?.aliases ?? []), ...(p.aliases ?? [])];
	const saved = old ? updatePerson(old.name, { background, aliases }, dir) : addPerson({ name, background, aliases }, dir);
	return saved ? `Saved person ${saved.name}: ${personText(saved)}` : "Nothing saved.";
}

/**
 * One-time move from the old about-me people.md ("## Name (= alias)" sections of dated lines) into rows: aliases from the
 * heading and "A = B (Pinyin)" lines plus every Feishu/WeChat id; last connection from the latest dated line. The
 * background and last note can be given per name (`condensed`, written by hand: no dates, quotes or ids); else the first
 * undated line and the latest dated line's first sentence.
 */
/** Other names and ids a people.md section mentions: "A = B (Pinyin)", Feishu/WeChat ids, WeChat names and talkers. */
function aliasesIn(head: string, lines: string[]): Set<string> {
	const aliases = new Set<string>();
	const add = (...xs: (string | undefined)[]) => { for (const x of xs) if (x?.trim()) aliases.add(x.trim()); };
	for (const m of head.matchAll(/=\s*([^)）,，]+)/g)) add(m[1]);
	for (const l of lines) {
		for (const m of l.matchAll(/\b((?:ou|oc)_[0-9a-f]{20,}|wxid_[0-9a-z]+)\b/g)) add(m[1]);
		for (const m of l.matchAll(/talker\s+([A-Za-z0-9_]{4,})/g)) add(m[1]);
		for (const m of l.matchAll(/WeChat name '([^']+)'/g)) add(m[1]);
		for (const m of l.matchAll(/(?:^|[:：]\s)([^\s=:：,，]{2,20}(?: \d+)?)\s*=\s*([^\s(（,，.。]{2,20})(?:\s*\(([A-Za-z][A-Za-z ]{2,30})\))?/g)) add(m[1], m[2], m[3]);
		for (const m of l.matchAll(/^\d{4}-\d\d-\d\d:\s*([^\s(（:]{2,20})\s*\(([A-Za-z][A-Za-z ]{2,30})\)/g)) add(m[1], m[2]);
		for (const m of l.matchAll(/brook sometimes says ([^\s)）]{2,20})/g)) add(m[1]);
	}
	return aliases;
}
/** The latest dated line: its day and its first sentence (no time prefix, no "(from …)"). */
function lastLine(lines: string[]): { at: string; note: string } {
	const last = lines.map(l => l.match(/^(\d{4}-\d\d-\d\d):\s*(.*)$/)).filter((m): m is RegExpMatchArray => !!m).sort((a, b) => a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0).at(-1);
	if (!last) return { at: "", note: "" };
	const note = last[2].replace(/\s*\(from [^)]*\)\s*$/, "").replace(/^\d{4}-\d\d-\d\d(?: [\d:–-]+)?\s*/, "").replace(/\s+/g, " ").trim();
	return { at: last[1], note: (note.match(/^.*?[.。](?=\s|$)/)?.[0] ?? note).slice(0, 160) };
}
export function parsePeopleMd(md: string, condensed: Record<string, { background?: string; last_note?: string; aliases?: string[] }> = {}): PersonInput[] {
	return md.split(/^## /m).slice(1).map(sec => {
		const [head, ...body] = sec.split("\n");
		const name = head.split(/\s*[(（]/)[0].trim(), c = condensed[name] ?? {};
		const lines = body.map(l => l.replace(/^[-*]\s*/, "").trim()).filter(Boolean);
		const aliases = aliasesIn(head, lines), last = lastLine(lines);
		for (const a of c.aliases ?? []) aliases.add(a);
		aliases.delete(name);
		return { name, aliases: [...aliases], background: c.background ?? lines.find(l => !/^\d{4}-/.test(l)) ?? "", last_at: last.at, last_note: c.last_note ?? last.note };
	}).filter(p => p.name);
}

/** Add the parsed people; ones already there keep their row (aliases merged). Returns how many rows were new. */
export function importPeople(list: PersonInput[], dir?: string): { added: number; merged: number } {
	let added = 0, merged = 0;
	for (const p of list) { if (getPerson(p.name ?? "", dir)) merged++; else added++; addPerson(p, dir); }
	return { added, merged };
}
