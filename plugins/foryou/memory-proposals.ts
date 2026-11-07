// Memory approval gate (brook 11-05): nothing an agent or the daemon learns is saved until brook taps Save.
// Every preference write (loops remember, the memory tool, autonomy rules, daemon memory edits and tidies,
// and agent file writes to memory, AGENTS.md or about-me) becomes a pending proposal here. Only brook's tap
// on the phone or Mac For you applies one (approveProposal); no agent tool can approve. No expiry, no maximum.
import { createHash, randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { addRule, removeRule, type Rule } from "./autonomy.ts";
import { applyCardEdits, logCardChanges, writeCard } from "./proactive-memory.ts";

export type ProposalChange =
	| { type: "card-edit"; card: string; add: string[]; remove: string[]; source?: string }
	| { type: "card-rewrite"; card: string; text: string; before?: string }
	| { type: "rule-add"; scope: Rule["scope"]; match: string; level: Rule["level"] }
	| { type: "rule-remove"; match: string; scope?: string }
	// An agent's write to a file outside For you's memory folder (AGENTS.md, about-me). Saving writes the new text as proposed.
	| { type: "file-write"; path: string; text: string; tool: string; base?: string }
	// An agent's shell command that would change such a file. Shown only; Save runs nothing (brook applies it himself).
	| { type: "file-command"; path: string; command: string }
	// brook 11-08: move the old memory folder out. index + people/ go to `to` (hub about-me), foryou.md to `rules`
	// (~/4u's rules file), then `from` is removed. Line cards are not moved (their rules went to folder rule files).
	| { type: "memory-move"; from: string; to: string; rules: string };

export interface Proposal { id: string; at: string; by: string; why?: string; change: ProposalChange }

const file = (dir: string) => join(dir, "memory-proposals.jsonl");

/** Open proposals, oldest first. The file is append-only: {proposal} lines and {id, decided} lines. */
export function listProposals(dir: string): Proposal[] {
	if (!existsSync(file(dir))) return [];
	const open = new Map<string, Proposal>();
	for (const l of readFileSync(file(dir), "utf8").split("\n")) {
		let e: any; try { e = JSON.parse(l); } catch { continue; }
		if (e?.decided && typeof e.id === "string") open.delete(e.id);
		else if (e?.id && e.change?.type) open.set(e.id, e as Proposal);
	}
	return [...open.values()];
}

/** The single way agents and the daemon ask to change memory. Never writes memory; brook decides later. */
export function proposeMemory(dir: string, p: { by: string; why?: string; change: ProposalChange }, now = new Date()): Proposal {
	const proposal: Proposal = { id: randomUUID().slice(0, 8), at: now.toISOString(), by: p.by, ...(p.why ? { why: p.why } : {}), change: p.change };
	mkdirSync(dir, { recursive: true });
	appendFileSync(file(dir), JSON.stringify(proposal) + "\n");
	return proposal;
}

/** One line for an agent's tool result, so its turn continues without waiting. */
export const proposedText = (p: Proposal) => `Proposed (id ${p.id}); not saved. brook decides in For you (Save / Don't save). Continue your work; do not wait for it.`;

const decide = (dir: string, id: string, decided: "saved" | "rejected", now: Date) => appendFileSync(file(dir), JSON.stringify({ id, decided, at: now.toISOString() }) + "\n");

/** brook tapped Save: apply the change, then close the proposal. Returns false when it is not open. */
export function approveProposal(dir: string, id: string, now = new Date()): { ok: boolean; note?: string } {
	const p = listProposals(dir).find(x => x.id === id);
	if (!p) return { ok: false };
	const c = p.change;
	let note: string | undefined;
	if (c.type === "card-edit") { const ch = applyCardEdits(dir, [{ card: c.card, add: c.add, remove: c.remove }], { source: c.source ?? p.by, now }); if (ch.length) logCardChanges(join(dir, "memory.log"), ch, now); }
	else if (c.type === "card-rewrite") { writeCard(dir, c.card, c.text); appendFileSync(join(dir, "memory.log"), `${now.toISOString()} ${c.card} tidied (approved)\n`); }
	else if (c.type === "rule-add") addRule(dir, { scope: c.scope, match: c.match, level: c.level }, now);
	else if (c.type === "rule-remove") removeRule(dir, c.match, c.scope);
	else if (c.type === "file-write") {
		// The file changed since it was proposed: writing would lose those changes. Keep it open, say so.
		const now_ = existsSync(c.path) ? readFileSync(c.path, "utf8") : "";
		if (c.base && createHash("sha256").update(now_).digest("hex").slice(0, 16) !== c.base) return { ok: false, note: `${c.path} changed since this was proposed; not saved. Don't save it, and ask for a fresh proposal.` };
		mkdirSync(dirname(c.path), { recursive: true }); const tmp = `${c.path}.${process.pid}.tmp`; writeFileSync(tmp, c.text); renameSync(tmp, c.path); }
	else if (c.type === "memory-move") {
		const blocking = listProposals(dir).filter(x => x.id !== id && x.change.type === "file-write" && /(^|\/)AGENTS\.md$/.test(x.change.path));
		if (blocking.length) return { ok: false, note: `Save the rule-file proposals first (${blocking.map(x => x.id).join(", ")}); the move removes the old line cards.` };
		const r = moveMemory(c.from, c.to, c.rules);
		note = `Moved ${r.people} people cards and the index to ${c.to}${r.rules ? `, rules to ${c.rules}` : ""}; removed ${c.from}.`;
	}
	else note = "Shell command not run; apply it yourself if you still want it.";
	decide(dir, id, "saved", now);
	return { ok: true, ...(note ? { note } : {}) };
}

/** brook tapped Don't save. */
export function rejectProposal(dir: string, id: string, now = new Date()): boolean {
	if (!listProposals(dir).some(x => x.id === id)) return false;
	decide(dir, id, "rejected", now);
	return true;
}

/** Short human summary for the row brook sees. */
export function describeProposal(p: Proposal): string {
	const c = p.change;
	switch (c.type) {
		case "card-edit": return [...c.add.map(l => `+ ${l}`), ...c.remove.map(l => `- ${l}`)].join("\n") || "(no lines)";
		case "card-rewrite": return `Rewrite card ${c.card} (${c.text.split("\n").length} lines)`;
		case "rule-add": return `Rule: ${c.scope} "${c.match}" -> ${c.level}`;
		case "rule-remove": return `Remove rule "${c.match}"`;
		case "file-write": return `Write ${c.path} (${c.tool})`;
		case "file-command": return `Command on ${c.path}: ${c.command.slice(0, 200)}`;
		case "memory-move": return `Move memory: index and people cards to ${c.to}, For you's rules to ${c.rules}, then remove ${c.from}`;
	}
}
export const proposalTarget = (p: Proposal) => "card" in p.change ? p.change.card : "path" in p.change ? p.change.path : p.change.type === "memory-move" ? p.change.from : "autonomy rules";

/** The memory move itself: copy (never overwrite what is already there), then remove the old folder. */
export function moveMemory(from: string, to: string, rules: string): { people: number; rules: boolean } {
	mkdirSync(join(to, "people"), { recursive: true });
	const copy = (a: string, b: string) => { if (existsSync(a) && !existsSync(b)) { mkdirSync(dirname(b), { recursive: true }); writeFileSync(b, readFileSync(a)); return true; } return false; };
	copy(join(from, "index.md"), join(to, "index.md"));
	let people = 0;
	for (const kind of ["people", "projects"]) { const d = join(from, kind); if (existsSync(d)) for (const f of readdirSync(d)) if (copy(join(d, f), join(to, kind, f))) people++; }
	const ruled = copy(join(from, "foryou.md"), rules);
	rmSync(from, { recursive: true, force: true });
	return { people, rules: ruled };
}
