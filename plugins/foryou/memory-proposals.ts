// Rule approval gate (brook 11-05; narrowed 11-10): autonomy rules and agent file writes to AGENTS.md, CLAUDE.md
// or about-me become a pending proposal here. Memory (SKILL.md, 4u.md, people.md via the memory tool, remember,
// the judge, the tidy) is no longer proposed: it is written directly and logged to memory.log (proactive-memory.ts). Only brook's tap
// on the phone or Mac 4u applies one (approveProposal); no agent tool can approve. No expiry, no maximum.
import { createHash, randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { addRule, removeRule, type Rule } from "./autonomy.ts";

export type ProposalChange =
	| { type: "rule-add"; scope: Rule["scope"]; match: string; level: Rule["level"] }
	| { type: "rule-remove"; match: string; scope?: string }
	// An agent's write to a file outside 4u's memory folder (AGENTS.md, about-me). Saving writes the new text as proposed.
	| { type: "file-write"; path: string; text: string; tool: string; base?: string }
	// An agent's shell command that would change such a file. Shown only; Save runs nothing (brook applies it himself).
	| { type: "file-command"; path: string; command: string }
	// Writes a shell process made to such files, undone by the guard (brook 11-10). Save sets each file (null = delete).
	| { type: "file-set"; path: string; command: string; files: { path: string; text: string | null }[] };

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
export const proposedText = (p: Proposal) => `Proposed (id ${p.id}); not saved. brook decides in 4u (Save / Don't save). Continue your work; do not wait for it.`;

const decide = (dir: string, id: string, decided: "saved" | "rejected", now: Date) => appendFileSync(file(dir), JSON.stringify({ id, decided, at: now.toISOString() }) + "\n");

/** brook tapped Save: apply the change, then close the proposal. Returns false when it is not open. */
export function approveProposal(dir: string, id: string, now = new Date()): { ok: boolean; note?: string } {
	const p = listProposals(dir).find(x => x.id === id);
	if (!p) return { ok: false };
	const c = p.change;
	let note: string | undefined;
	if (c.type === "rule-add") addRule(dir, { scope: c.scope, match: c.match, level: c.level }, now);
	else if (c.type === "rule-remove") removeRule(dir, c.match, c.scope);
	else if (c.type === "file-write") {
		// The file changed since it was proposed: writing would lose those changes. Keep it open, say so.
		const now_ = existsSync(c.path) ? readFileSync(c.path, "utf8") : "";
		if (c.base && createHash("sha256").update(now_).digest("hex").slice(0, 16) !== c.base) return { ok: false, note: `${c.path} changed since this was proposed; not saved. Don't save it, and ask for a fresh proposal.` };
		mkdirSync(dirname(c.path), { recursive: true }); const tmp = `${c.path}.${process.pid}.tmp`; writeFileSync(tmp, c.text); renameSync(tmp, c.path); }
	else if (c.type === "file-set") {
		for (const f of c.files) {
			if (f.text === null) { rmSync(f.path, { force: true }); continue; }
			mkdirSync(dirname(f.path), { recursive: true }); const tmp = `${f.path}.${process.pid}.tmp`; writeFileSync(tmp, f.text); renameSync(tmp, f.path);
		}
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
		case "rule-add": return `Rule: ${c.scope} "${c.match}" -> ${c.level}`;
		case "rule-remove": return `Remove rule "${c.match}"`;
		case "file-write": return `Write ${c.path} (${c.tool})`;
		case "file-set": return `Set ${c.files.map(f => f.path).join(", ")} (from: ${c.command.slice(0, 200)})`;
		case "file-command": return `Command on ${c.path}: ${c.command.slice(0, 200)}`;
	}
}
export const proposalTarget = (p: Proposal) => "path" in p.change ? p.change.path : "autonomy rules";


