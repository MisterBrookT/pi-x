// What the Memory view shows for each open proposal: who, when, which file or card, and the change as +/- lines.
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { describeProposal, listProposals, proposalTarget, type Proposal } from "./memory-proposals.ts";

const short = (p: string) => p.startsWith(homedir() + "/") ? "~" + p.slice(homedir().length) : p;

/** Lines removed and added, in order (a set diff is enough for short rule files; whitespace-only lines skipped). */
export function lineDiff(before: string, after: string): string {
	const b = before.split("\n"), a = after.split("\n"), bs = new Set(b), as = new Set(a);
	const out = [...b.filter(l => l.trim() && !as.has(l)).map(l => `- ${l}`), ...a.filter(l => l.trim() && !bs.has(l)).map(l => `+ ${l}`)];
	return out.length ? out.slice(0, 40).join("\n") + (out.length > 40 ? `\n… ${out.length - 40} more` : "") : "(no visible change)";
}

const text = (p: Proposal) => {
	const c = p.change;
	if (c.type === "file-write") return lineDiff(existsSync(c.path) ? readFileSync(c.path, "utf8") : "", c.text);
	if (c.type === "file-set") return c.files.map(f => `${f.path}\n${f.text === null ? "(delete)" : lineDiff(existsSync(f.path) ? readFileSync(f.path, "utf8") : "", f.text)}`).join("\n\n");
	if (c.type === "file-command") return `$ ${c.command.slice(0, 600)}\nSave will not run it.`;
	return describeProposal(p);
};

export const proposalRows = (dir: string) => listProposals(dir).map(p => ({ id: p.id, at: p.at, by: p.by, ...(p.why ? { why: p.why } : {}), target: short(proposalTarget(p)), kind: p.change.type, text: text(p) }));
