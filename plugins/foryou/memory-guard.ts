// Guard D of the memory gate (brook 11-05): an agent's write to brook's memory or rule files is not written
// and not a dead end. It becomes a proposal in For you (Save / Don't save) and the agent is told to carry on.
// Covers the write and edit tools exactly, and shell commands by pattern (a command that changes such a file
// in a way the pattern misses is not caught; that limit is documented, not hidden).
import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { proposeMemory, type Proposal } from "./memory-proposals.ts";

/** Real path, following symlinks of the file or (when it does not exist yet) of its nearest existing parent. */
function real(p: string): string {
	try { return realpathSync(p); } catch { const d = dirname(p); return d === p ? p : join(real(d), basename(p)); }
}

export function protectedRoots(home = homedir(), proactiveDir = join(home, ".pix/proactive")) {
	return {
		dirs: [join(proactiveDir, "memory"), join(home, "workspace/hub/skills/about-me")].map(real),
		files: [join(proactiveDir, "memory.md"), join(proactiveDir, "autonomy-rules.json"), join(proactiveDir, "memory-proposals.jsonl")].map(real),
	};
}

/** Is this path one of brook's memory or rule files? Any AGENTS.md or CLAUDE.md counts too. */
export function isProtected(path: string, roots = protectedRoots()): boolean {
	const r = real(path);
	if (/^(AGENTS|CLAUDE)\.md$/i.test(basename(r))) return true;
	return roots.files.includes(r) || roots.dirs.some(d => r === d || r.startsWith(d + "/"));
}

const NAMES = /(AGENTS\.md|CLAUDE\.md|about-me\/|\.pix\/proactive\/(memory\b|memory\.md|autonomy-rules\.json|memory-proposals\.jsonl))/i;
const WRITES = /(>{1,2}\s*["']?[~$\/\w.-]|\btee\b|\bsed\s+(-\w*\s+)*-i|\bperl\s+-\w*i|\bmv\b|\bcp\b|\brm\b|\bln\b|\btruncate\b|\bdd\b|\bpatch\b|\bgit\s+(checkout|restore|apply|stash|reset|mv|rm)\b|writeFile|write_text|appendFile|\.write\(|open\([^)]*["'][wax+]|\binstall\b)/;

/** The protected file a shell command would change, or undefined. Reads (cat, grep, rg…) pass. */
export function bashTarget(command: string): string | undefined {
	const m = command.match(NAMES);
	return m && WRITES.test(command) ? m[1] : undefined;
}

const sha = (t: string) => createHash("sha256").update(t).digest("hex").slice(0, 16);

/** Apply exact-text edits like the edit tool: each oldText must occur exactly once in the original. */
export function applyEdits(text: string, edits: { oldText: string; newText: string }[]): string | undefined {
	const spans: [number, number, string][] = [];
	for (const e of edits) {
		const at = text.indexOf(e.oldText);
		if (!e.oldText || at < 0 || text.indexOf(e.oldText, at + 1) >= 0) return undefined;
		spans.push([at, at + e.oldText.length, e.newText]);
	}
	spans.sort((a, b) => b[0] - a[0]);
	for (let i = 1; i < spans.length; i++) if (spans[i][1] > spans[i - 1][0]) return undefined;
	let out = text;
	for (const [a, b, n] of spans) out = out.slice(0, a) + n + out.slice(b);
	return out;
}

const told = (p: Proposal) => `Not written: changes to brook's memory, rules, AGENTS.md or about-me need his approval. Proposed for him as ${p.id} (he taps Save or Don't save in For you, later). Do not retry or work around this; continue your work.`;

/** The tool_call handler. Returns a block result (with the proposal made) for protected writes, else undefined. */
export function guardToolCall(event: { toolName: string; input: any }, o: { dir: string; cwd: string; by: string; roots?: ReturnType<typeof protectedRoots> }): { block: true; reason: string } | undefined {
	const abs = (p: string) => { const x = String(p ?? "").replace(/^@/, "").replace(/^~(?=\/|$)/, homedir()); return isAbsolute(x) ? x : resolve(o.cwd, x); };
	const roots = o.roots ?? protectedRoots();
	if (event.toolName === "write" && typeof event.input?.path === "string" && isProtected(abs(event.input.path), roots)) {
		const path = real(abs(event.input.path)), before = existsSync(path) ? readFileSync(path, "utf8") : "";
		return { block: true, reason: told(proposeMemory(o.dir, { by: o.by, change: { type: "file-write", path, text: String(event.input.content ?? ""), tool: "write", base: sha(before) } })) };
	}
	if (event.toolName === "edit" && typeof event.input?.path === "string" && isProtected(abs(event.input.path), roots)) {
		const path = real(abs(event.input.path));
		const before = existsSync(path) ? readFileSync(path, "utf8") : undefined;
		const edits = Array.isArray(event.input.edits) ? event.input.edits : [{ oldText: event.input.oldText, newText: event.input.newText }];
		const after = before === undefined ? undefined : applyEdits(before, edits);
		if (after === undefined) return { block: true, reason: "Not written and not proposed: this edit does not apply (file missing, or an oldText is not found exactly once). It targets brook's memory or rule files, which change only with his approval." };
		return { block: true, reason: told(proposeMemory(o.dir, { by: o.by, change: { type: "file-write", path, text: after, tool: "edit", base: sha(before!) } })) };
	}
	if (event.toolName === "bash" && typeof event.input?.command === "string") {
		const target = bashTarget(event.input.command);
		if (target) return { block: true, reason: told(proposeMemory(o.dir, { by: o.by, change: { type: "file-command", path: target, command: event.input.command.slice(0, 4000) } })) };
	}
	return undefined;
}

export { sha as contentHash };
