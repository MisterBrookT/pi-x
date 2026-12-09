// Shared memory, flat in the hub about-me skill (brook 11-10): SKILL.md (who brook is), 4u.md (how 4u works).
// People are rows in foryou.db (people.ts, brook 12-01), not a file. See memoryHome. Lines of work have no card (their AGENTS.md).
// Who reads what, fresh on every turn:
//   4u (coordinator)       4u-prompt.md + 4u.md (coordinatorContext)
//   a session on a line         index "About me" (lineMemory); its rules come from the folder's AGENTS.md, which Pi loads;
//                               the line's owner and any session holding an open loop on it (sessionLine)
//   the source-message judge    the index plus the people the new messages touch (memoryForPrompt)
//   any other session           nothing; rules for every session live in AGENTS.md and skills, not here
// brook 11-11: agents' memory changes (foryou remember, targets brook and 4u) are asked right away in the session as a Save / Don't save
// question (memory-ask.ts); people are written directly (people.ts, brook 12-01). Save writes and appends to memory.log. brook's own edits in the view apply at once.
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { Msg, Source } from "./proactive.ts";
import { personText, relevantPeople } from "./people.ts";
import { markMemorySeen, memorySeenAt, memoryUnseen } from "./memory-badge.ts";

export interface CardEdit { card: string; add: string[]; remove: string[] }

const norm = (l: string) => l.trim().replace(/^[-*]\s*/, "").replace(/^\d{4}-\d{2}-\d{2}:\s*/, "").replace(/\s*\(from [^)]*\)$/, "");
// Old generated sections of the index (people.md one-liners): cut when read.
const OLD_GENERATED = ["## People (generated", "## Cards"];

/**
 * The memory target from tool input: target=brook|4u. brook 11-17: the old card= names are gone. target=person goes to
 * the people table (people.ts), not here.
 */
export function memoryTarget(p: { target?: string }): string | undefined {
	const t = String(p.target ?? "").trim().toLowerCase();
	return t === "brook" ? "index" : t === "4u" ? "4u" : undefined;
}

/** A safe card name: "index" (SKILL.md) or "4u" (4u.md). Old log lines say "foryou". */
export function cardName(raw: unknown): string | undefined {
	const s = String(raw ?? "").trim().replace(/\.md$/, "");
	if (s === "index" || s === "4u") return s;
	return s === "foryou" ? "4u" : undefined;
}

/**
 * Where the memory lives (brook 11-10: flat, in the hub about-me skill). Two files:
 *   SKILL.md   who brook is and his preferences (card "index"; its frontmatter is kept)
 *   4u.md      how 4u works (card "4u"; only the 4u session loads it)
 * People are the foryou.db people table (brook 12-01). The real proactive folder uses ~/workspace/hub/skills/about-me;
 * PHI_ABOUT_ME overrides; any other folder (tests, PHI_PROACTIVE_DIR) keeps the files under <dir>/memory.
 * @public */
export function memoryHome(dir: string, home = homedir()) {
	const root = process.env.PHI_ABOUT_ME ?? (resolve(dir) === join(home, ".phi", "proactive") ? join(home, "workspace", "hub", "skills", "about-me") : join(dir, "memory"));
	return { root, index: join(root, "SKILL.md"), foryou: join(root, "4u.md") };
}
export const memoryDir = (dir: string) => memoryHome(dir).root;

const read = (f: string) => { try { return readFileSync(f, "utf8"); } catch { return ""; } };
const put = (f: string, t: string) => { mkdirSync(dirname(f), { recursive: true }); const tmp = `${f}.${process.pid}.tmp`; writeFileSync(tmp, t); renameSync(tmp, f); };

/** One card's text. */
function readCard(dir: string, name: string): string | undefined {
	const h = memoryHome(dir), f = name === "index" ? h.index : h.foryou;
	return existsSync(f) ? read(f) : undefined;
}
function putCard(dir: string, name: string, text: string) { const h = memoryHome(dir); put(name === "index" ? h.index : h.foryou, text); }

/** 4u's own operating rules and preferences (how to work with brook), apart from facts about him and others. */
export const readForYouRules = (dir: string) => readCard(dir, "4u") ?? "";
/** @public */
export const readIndex = (dir: string) => readCard(dir, "index") ?? "";

const cut = (index: string) => { const i = OLD_GENERATED.map(g => index.indexOf(`\n${g}`)).filter(i => i >= 0); return (i.length ? index.slice(0, Math.min(...i)) : index).trimEnd(); };

/** What the judge reads: the index, then each person the messages touch (people table). */
export function memoryForPrompt(dir: string, o: { msgs: Msg[]; source?: Source; extra?: string }): string {
	const index = cut(readIndex(dir)).trim();
	const people = relevantPeople(dir, o);
	return [index || "(empty)", ...(people.length ? [`## People\n${people.map(p => `- ${personText(p)}`).join("\n")}`] : [])].join("\n\n");
}

/** Apply edits to cards. New lines get a date and the source; a new card starts with a "# name" title. */
export function applyCardEdits(dir: string, edits: CardEdit[], o: { source?: string; now?: Date } = {}): { card: string; added: string[]; removed: string[] }[] {
	return editCards(dir, edits, o).map(({ card, added, removed, text }) => { putCard(dir, card, text); return { card, added, removed }; });
}
function editCards(dir: string, edits: CardEdit[], o: { source?: string; now?: Date } = {}): { card: string; added: string[]; removed: string[]; text: string }[] {
	const day = (o.now ?? new Date()).toISOString().slice(0, 10);
	const changes: { card: string; added: string[]; removed: string[]; text: string }[] = [];
	for (const e of edits) {
		const name = cardName(e.card);
		if (!name) continue;
		const old = readCard(dir, name) ?? (name === "index" ? "# About brook\n" : "# How 4u works with brook\n");
		const drop = new Set(e.remove.map(norm));
		const removed: string[] = [];
		const lines = old.split("\n").filter(l => { if (l.trim() && !l.startsWith("#") && drop.has(norm(l))) { removed.push(l.trim()); return false; } return true; });
		const have = new Set(lines.map(norm));
		const added = e.add.map(l => l.trim()).filter(Boolean).filter(l => !have.has(norm(l)) && (have.add(norm(l)), true))
			.map(l => `- ${day}: ${norm(l)}${o.source ? ` (from ${o.source})` : ""}`);
		if (!added.length && !removed.length) continue;
		changes.push({ card: name, added, removed, text: [...lines.join("\n").trimEnd().split("\n"), ...added].join("\n") + "\n" });
	}
	return changes;
}

/** What remember would change, without writing: the card and the exact dated lines added and removed. */
export function previewMemoryEdit(dir: string, card: string, add: string[], remove: string[], source: string, now = new Date()): { card: string; added: string[]; removed: string[] } | undefined {
	const [c] = editCards(dir, [{ card, add, remove }], { source, now });
	return c && { card: c.card, added: c.added, removed: c.removed };
}

/** brook said Save to remember: write the card now and log it to memory.log. */
export function saveMemoryEdit(dir: string, card: string, add: string[], remove: string[], source: string, now = new Date()) {
	const ch = applyCardEdits(dir, [{ card, add, remove }], { source, now });
	if (ch.length) logCardChanges(join(dir, "memory.log"), ch, now);
	return ch;
}

export function logCardChanges(file: string, changes: { card: string; added: string[]; removed: string[] }[], now = new Date()) {
	const stamp = now.toISOString();
	const lines = changes.flatMap(c => [...c.added.map(l => `${stamp} ${c.card} + ${l}`), ...c.removed.map(l => `${stamp} ${c.card} - ${l}`)]);
	if (lines.length) appendFileSync(file, lines.join("\n") + "\n");
}

// What brook sees: recent memory changes (from memory.log), how many he has not looked at, and removing one.
export interface MemoryChange { at: string; card: string; op: "+" | "-"; line: string }
function memoryChanges(dir: string, limit = 40): MemoryChange[] {
	let text = ""; try { text = readFileSync(join(dir, "memory.log"), "utf8"); } catch { return []; }
	const out: MemoryChange[] = [];
	for (const l of text.split("\n")) {
		const m = l.match(/^(\S+) (\S+) ([+-]) (.+)$/);
		if (m && cardName(m[2])) out.push({ at: m[1], card: cardName(m[2])!, op: m[3] as "+" | "-", line: m[4] });
	}
	return out.slice(-limit).reverse();
}
export { markMemorySeen, memoryUnseen };

/** The Memory view: every card (index first) and the recent changes. Only this folder; nothing else is readable. */
export function memoryView(dir: string) {
	return { cards: [{ name: "4u", text: readForYouRules(dir) }, { name: "index", text: readIndex(dir) }].filter(c => c.text.trim()), changes: memoryChanges(dir), seenAt: memorySeenAt(dir), unseen: memoryUnseen(dir) };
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
	return cut(readIndex(dir)).trim();
}
