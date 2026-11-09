// Shared memory, flat in the hub about-me skill (brook 11-10): SKILL.md (who brook is), 4u.md (how 4u works),
// people.md (one "## Name" section per person). See memoryHome. Lines of work have no card (their AGENTS.md).
// Who reads what, fresh on every turn:
//   4u (coordinator)       everything (memoryAll + foryou.md)
//   a session on a line         index "About me" (lineMemory); its rules come from the folder's AGENTS.md, which Pi loads;
//                               the line's owner and any session holding an open loop on it (sessionLine)
//   the source-message judge    the whole index plus the cards the new messages mention (memoryForPrompt)
//   any other session           nothing; rules for every session live in AGENTS.md and skills, not here
// Sessions write memory directly (no approval queue, brook 11-10); every change is a dated, sourced line appended to memory.log.
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { Msg, Source } from "./proactive.ts";
import { markMemorySeen, memorySeenAt, memoryUnseen } from "../core/memory-badge.ts";
import { proposalRows } from "./memory-proposal-rows.ts";

export interface CardEdit { card: string; add: string[]; remove: string[] }
export interface Card { name: string; text: string }

const norm = (l: string) => l.trim().replace(/^[-*]\s*/, "").replace(/^\d{4}-\d{2}-\d{2}:\s*/, "").replace(/\s*\(from [^)]*\)$/, "");
const GENERATED = "## Cards";

/** A safe card name: "index" (SKILL.md), "foryou" (4u.md) or "people/<name>" (a section of people.md). */
export function cardName(raw: unknown): string | undefined {
	const s = String(raw ?? "").trim().replace(/\.md$/, "");
	if (s === "index" || s === "foryou") return s;
	const m = s.match(/^people\/(.+)$/);
	if (!m) return undefined;
	const name = m[1].replace(/[\/\\:*?"<>|#\u0000-\u001f]/g, "").replace(/^\.+/, "").trim().slice(0, 60);
	return name ? `people/${name}` : undefined;
}

/**
 * Where the memory lives (brook 11-10: flat, in the hub about-me skill). Three files:
 *   SKILL.md   who brook is and his preferences (card "index"; its frontmatter is kept)
 *   4u.md      how 4u works (card "foryou"; only the 4u session loads it)
 *   people.md  one "## Name" section per person (cards "people/<name>")
 * The real proactive folder uses ~/workspace/hub/skills/about-me; PIX_ABOUT_ME overrides; any other folder
 * (tests, PIX_PROACTIVE_DIR) keeps the three files under <dir>/memory.
 */
export function memoryHome(dir: string, home = homedir()) {
	const root = process.env.PIX_ABOUT_ME ?? (resolve(dir) === join(home, ".pix", "proactive") ? join(home, "workspace", "hub", "skills", "about-me") : join(dir, "memory"));
	return { root, index: join(root, "SKILL.md"), foryou: join(root, "4u.md"), people: join(root, "people.md") };
}
export const memoryDir = (dir: string) => memoryHome(dir).root;

const read = (f: string) => { try { return readFileSync(f, "utf8"); } catch { return ""; } };
const put = (f: string, t: string) => { mkdirSync(dirname(f), { recursive: true }); const tmp = `${f}.${process.pid}.tmp`; writeFileSync(tmp, t); renameSync(tmp, f); };

/** people.md split into sections: [{ head: "Oak (mentor)", name: "Oak", body }]. Text before the first "## " is the preamble. */
function peopleSections(text: string) {
	const parts = text.split(/^## /m);
	const pre = parts.shift() ?? "";
	return { pre, list: parts.map(p => { const nl = p.indexOf("\n"); const head = (nl < 0 ? p : p.slice(0, nl)).trim(); return { head, name: head.split(/\s+\(|[,，]/)[0].trim(), body: nl < 0 ? "" : p.slice(nl + 1).trim() }; }) };
}
const joinPeople = (pre: string, list: { head: string; body: string }[]) => `${pre.trimEnd() || "# People"}\n\n${list.map(s => `## ${s.head}\n${s.body}`.trimEnd()).join("\n\n")}\n`;

export function listCards(dir: string): Card[] {
	return peopleSections(read(memoryHome(dir).people)).list.filter(s => s.name).map(s => ({ name: `people/${s.name}`, text: `# ${s.head}\n${s.body}\n` }));
}

/** One card's text (people cards start with "# heading"). */
function readCard(dir: string, name: string): string | undefined {
	const h = memoryHome(dir);
	if (name === "index") return existsSync(h.index) ? read(h.index) : undefined;
	if (name === "foryou") return existsSync(h.foryou) ? read(h.foryou) : undefined;
	return listCards(dir).find(c => c.name === name)?.text;
}
function putCard(dir: string, name: string, text: string) {
	const h = memoryHome(dir);
	if (name === "index") return put(h.index, text);
	if (name === "foryou") return put(h.foryou, text);
	const { pre, list } = peopleSections(read(h.people));
	const nl = text.indexOf("\n"), head = text.slice(0, nl < 0 ? undefined : nl).replace(/^#\s*/, "").trim(), body = nl < 0 ? "" : text.slice(nl + 1).trim();
	const who = name.slice("people/".length), i = list.findIndex(s => s.name === who);
	if (i >= 0) list[i] = { ...list[i], head: head || list[i].head, body }; else list.push({ head: head || who, name: who, body });
	put(h.people, joinPeople(pre, list));
}

/** 4u's own operating rules and preferences (how to work with brook), apart from facts about him and others. */
export const readForYouRules = (dir: string) => readCard(dir, "foryou") ?? "";
export const readIndex = (dir: string) => readCard(dir, "index") ?? "";

/** The first fact line of a card: its one-line summary in the index. */
const summary = (text: string) => norm(text.split("\n").find(l => /^[-*] /.test(l.trim())) ?? "").slice(0, 120);

/** Rewrite the generated "## Cards" section of the index: one line per card. */
export function withCardList(index: string, cards: Card[]): string {
	const i = index.indexOf(`\n${GENERATED}`);
	const head = (i >= 0 ? index.slice(0, i) : index).trimEnd();
	const list = cards.map(c => `- ${c.name}: ${summary(c.text)}`).join("\n");
	return `${head}\n\n${GENERATED} (generated; edit the cards, not this list)\n${list || "(none yet)"}\n`;
}

/** Words a card is recognised by: its file name, and anything in its first line before ":" or "(". */
const aliases = (c: Card) => {
	const base = c.name.split("/")[1];
	const head = c.text.split("\n")[0].replace(/^#\s*/, "");
	return [base, ...head.split(/[,，/、]|\s+aka\s+/)].map(s => s.trim()).filter(s => s.length >= 2);
};

/** The cards these messages touch: named in the text, the sender, the source name, or the project folder. */
export function relevantCards(cards: Card[], o: { msgs: Msg[]; source?: Source; extra?: string }, max = 8): Card[] {
	const hay = [o.source?.name ?? "", String(o.source?.project ?? ""), o.extra ?? "", ...o.msgs.map(m => `${m.sender} ${m.text}`)].join("\n").toLowerCase();
	return cards.filter(c => aliases(c).some(a => hay.includes(a.toLowerCase()))).slice(0, max);
}

/** What the judge reads: the index, then the full text of each relevant card. */
export function memoryForPrompt(dir: string, o: { msgs: Msg[]; source?: Source; extra?: string }): string {
	const cards = listCards(dir);
	const index = withCardList(readIndex(dir), cards).trim();
	const hits = relevantCards(cards, o);
	return [index || "(empty)", ...hits.map(c => `### Card ${c.name}\n${c.text.trim()}`)].join("\n\n");
}

/** Everything (index + every card): for the 4u coordinator, which may work on any loop. */
export function memoryAll(dir: string): string {
	const cards = listCards(dir);
	return [withCardList(readIndex(dir), cards).trim(), ...cards.map(c => `### Card ${c.name}\n${c.text.trim()}`)].filter(Boolean).join("\n\n");
}

/** Apply edits to cards. New lines get a date and the source; a new card starts with a "# name" title. */
export function applyCardEdits(dir: string, edits: CardEdit[], o: { source?: string; now?: Date } = {}): { card: string; added: string[]; removed: string[] }[] {
	const day = (o.now ?? new Date()).toISOString().slice(0, 10);
	const changes: { card: string; added: string[]; removed: string[] }[] = [];
	for (const e of edits) {
		const name = cardName(e.card);
		if (!name) continue;
		const old = readCard(dir, name) ?? (name === "index" ? "# About brook\n" : name === "foryou" ? "# How 4u works with brook\n" : `# ${name.split("/")[1]}\n`);
		const drop = new Set(e.remove.map(norm));
		const removed: string[] = [];
		const lines = old.split("\n").filter(l => { if (l.trim() && !l.startsWith("#") && drop.has(norm(l))) { removed.push(l.trim()); return false; } return true; });
		const have = new Set(lines.map(norm));
		const added = e.add.map(l => l.trim()).filter(Boolean).filter(l => !have.has(norm(l)) && (have.add(norm(l)), true))
			.map(l => `- ${day}: ${norm(l)}${o.source ? ` (from ${o.source})` : ""}`);
		if (!added.length && !removed.length) continue;
		putCard(dir, name, [...lines.join("\n").trimEnd().split("\n"), ...added].join("\n") + "\n");
		changes.push({ card: name, added, removed });
	}
	return changes;
}

/** Every memory write (memory tool, loops remember, the judge, the tidy) goes here: applied directly, logged to memory.log (brook 11-10). */
export function remember(dir: string, card: string, add: string[], remove: string[], source: string, now = new Date()) {
	const ch = applyCardEdits(dir, [{ card, add, remove }], { source, now });
	if (ch.length) logCardChanges(join(dir, "memory.log"), ch, now);
	return ch;
}

export function logCardChanges(file: string, changes: { card: string; added: string[]; removed: string[] }[], now = new Date()) {
	const stamp = now.toISOString();
	const lines = changes.flatMap(c => [...c.added.map(l => `${stamp} ${c.card} + ${l}`), ...c.removed.map(l => `${stamp} ${c.card} - ${l}`)]);
	if (lines.length) appendFileSync(file, lines.join("\n") + "\n");
}

/** Overwrite one card with a tidied text (weekly tidy). Returns false when the name is bad or text empty. */
export function writeCard(dir: string, name: string, text: string, now = new Date()): boolean {
	const n = cardName(name);
	if (!n || !text.trim()) return false;
	putCard(dir, n, text.trim() + "\n");
	appendFileSync(join(dir, "memory.log"), `${now.toISOString()} ${n} tidied\n`);
	return true;
}

export const tidyPrompt = (name: string, text: string, now: string) => `You keep one memory card for brook's proactive assistant. Today is ${now}.
Rewrite the card "${name}" below so it stays short and true:
- merge duplicate or near-duplicate lines into one (keep the earliest date and the sources)
- drop lines that are clearly outdated or replaced by a newer line
- keep the "# title" first line, keep "- YYYY-MM-DD: fact (from source)" line format, keep any undated base facts
- never invent facts; at most 20 lines
Reply with the full new card text only, no prose, no code fence.

${text}`;

// What brook sees: recent memory changes (from memory.log), how many he has not looked at, and removing one.
export interface MemoryChange { at: string; card: string; op: "+" | "-"; line: string }
export function memoryChanges(dir: string, limit = 40): MemoryChange[] {
	let text = ""; try { text = readFileSync(join(dir, "memory.log"), "utf8"); } catch { return []; }
	const out: MemoryChange[] = [];
	for (const l of text.split("\n")) {
		const m = l.match(/^(\S+) (\S+) ([+-]) (.+)$/);
		if (m && cardName(m[2])) out.push({ at: m[1], card: m[2], op: m[3] as "+" | "-", line: m[4] });
	}
	return out.slice(-limit).reverse();
}
export { markMemorySeen, memorySeenAt, memoryUnseen };

/** The Memory view: every card (index first) and the recent changes. Only this folder; nothing else is readable. */
export function memoryView(dir: string) {
	return { cards: [{ name: "foryou", text: readForYouRules(dir) }, { name: "index", text: readIndex(dir) }, ...listCards(dir)].filter(c => c.text.trim()), changes: memoryChanges(dir), seenAt: memorySeenAt(dir), unseen: memoryUnseen(dir), proposals: proposalRows(dir) };
}

/** brook rewrites one line (from the view): remove the old, add the new, both logged. */
export function editMemoryLine(dir: string, card: string, line: string, text: string, now = new Date()): boolean {
	if (!text.trim()) return removeMemoryLine(dir, card, line, now);
	const ch = applyCardEdits(dir, [{ card, add: [text.trim()], remove: [line] }], { source: "brook", now });
	if (ch.length) logCardChanges(join(dir, "memory.log"), ch, now);
	return ch.some(c => c.removed.length > 0);
}

/** brook removes one line (from the view). Logged like any other change. */
export function removeMemoryLine(dir: string, card: string, line: string, now = new Date()): boolean {
	const ch = applyCardEdits(dir, [{ card, add: [], remove: [line] }], { now });
	if (ch.length) logCardChanges(join(dir, "memory.log"), ch, now);
	return ch.some(c => c.removed.length > 0);
}

/** What a line's owner session reads each turn: about brook. The line's own rules are its folder's AGENTS.md (Pi loads it). */
export function lineMemory(dir: string, _lineId?: string): string {
	return readIndex(dir).split(`\n${GENERATED}`)[0].trim();
}
