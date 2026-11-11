// Guard D of the memory gate (brook 11-05): an agent's write to brook's memory or rule files is not written
// without brook's Save. brook 11-11: "they should just as a normal question ... so that i can decide instantly":
// the session asks him right away (Save / Don't save, with the diff). No UI or Don't save: not written, nothing queued.
// Covers the write and edit tools exactly, and shell commands by pattern up front plus a before/after snapshot
// of the protected files around every bash call, so any process's writes are asked about, and undone unless saved.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { askBrook, lineDiff, typedText } from "./memory-ask.ts";

/** Real path, following symlinks of the file or (when it does not exist yet) of its nearest existing parent. */
function real(p: string): string {
	try { return realpathSync(p); } catch { const d = dirname(p); return d === p ? p : join(real(d), basename(p)); }
}

export function protectedRoots(home = homedir(), proactiveDir = join(home, ".pix/proactive")) {
	return {
		dirs: [join(proactiveDir, "memory"), join(home, "workspace/hub/skills/about-me")].map(real),
		files: [join(proactiveDir, "memory.md"), join(proactiveDir, "memory-proposals.jsonl")].map(real),
	};
}

/** Is this path one of brook's memory or rule files? Any AGENTS.md or CLAUDE.md counts too. */
export function isProtected(path: string, roots = protectedRoots()): boolean {
	const r = real(path);
	if (/^(AGENTS|CLAUDE)\.md$/i.test(basename(r))) return true;
	return roots.files.includes(r) || roots.dirs.some(d => r === d || r.startsWith(d + "/"));
}

const NAMES = /(AGENTS\.md|CLAUDE\.md|about-me\/|\.pix\/proactive\/(memory\b|memory\.md|memory-proposals\.jsonl))/i;
const WRITES = /(>{1,2}\s*["']?[~$\/\w.-]|\btee\b|\bsed\s+(-\w*\s+)*-i|\bperl\s+-\w*i|\bmv\b|\bcp\b|\brm\b|\bln\b|\btruncate\b|\bdd\b|\bpatch\b|\bgit\s+(checkout|restore|apply|stash|reset|mv|rm)\b|writeFile|write_text|appendFile|\.write\(|open\([^)]*["'][wax+]|\binstall\b)/;

/** The protected file a shell command would change, or undefined. Reads (cat, grep, rg…) pass. */
export function bashTarget(command: string): string | undefined {
	command = command.replace(/[012&]?>{1,2}\s*\/dev\/null\b/g, " ").replace(/[012]?>&[012]\b/g, " ");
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

type Opts = { dir: string; cwd: string; by: string; roots?: ReturnType<typeof protectedRoots>; ctx?: any; events?: any };
const tilde = (p: string) => p.startsWith(homedir() + "/") ? "~" + p.slice(homedir().length) : p;
const NO_UI = "Not written: changes to brook's memory, rules, X or about-me need his Save, and this session cannot ask him (no UI). Ask brook in your reply, with the exact change; do not retry or work around this.".replace("X", "AGENTS" + ".md");
const NO = "Not written: brook chose Don't save. Do not retry or work around this; continue your work.";
/** Ask brook now; undefined lets the call run, else a block with why. */
// brook 11-11: the normal question (context = the +/- lines per file), with a typed "Something else" sent back unapplied.
async function ask(o: Opts, id: string, question: string, context: string): Promise<{ block: true; reason: string } | undefined> {
	const a = await askBrook(o.ctx, { id, question, context, events: o.events });
	if (a.kind === "save") return undefined;
	return { block: true, reason: a.kind === "typed" ? typedText(id, a.text) : a.kind === "noui" ? NO_UI : NO };
}
const canAsk = (ctx: any) => !!ctx?.hasUI && typeof ctx?.ui?.custom === "function";

/** The tool_call handler: a protected write, edit or shell change is asked first. Save lets it run; else it is blocked. */
export async function guardToolCall(event: { toolName: string; toolCallId?: string; input: any }, o: Opts): Promise<{ block: true; reason: string } | undefined> {
	const abs = (p: string) => { const x = String(p ?? "").replace(/^@/, "").replace(/^~(?=\/|$)/, homedir()); return isAbsolute(x) ? x : resolve(o.cwd, x); };
	const roots = o.roots ?? protectedRoots();
	if (event.toolName === "write" && typeof event.input?.path === "string" && isProtected(abs(event.input.path), roots)) {
		const path = real(abs(event.input.path)), before = existsSync(path) ? readFileSync(path, "utf8") : "";
		return ask(o, event.toolCallId ?? "write", `${o.by} wants to change brook's memory or rules. Save it?`, `${tilde(path)}${before ? "" : " (new)"}\n${lineDiff(before, String(event.input.content ?? ""))}`);
	}
	if (event.toolName === "edit" && typeof event.input?.path === "string" && isProtected(abs(event.input.path), roots)) {
		const path = real(abs(event.input.path));
		const before = existsSync(path) ? readFileSync(path, "utf8") : undefined;
		const edits = Array.isArray(event.input.edits) ? event.input.edits : [{ oldText: event.input.oldText, newText: event.input.newText }];
		const after = before === undefined ? undefined : applyEdits(before, edits);
		if (after === undefined) return { block: true, reason: "Not written and brook was not asked: this edit does not apply (file missing, or an oldText is not found exactly once). It targets brook's memory or rule files, which change only with his Save." };
		return ask(o, event.toolCallId ?? "edit", `${o.by} wants to change brook's memory or rules. Save it?`, `${tilde(path)}\n${lineDiff(before!, after)}`);
	}
	if (event.toolName === "bash" && typeof event.input?.command === "string") {
		const target = bashTarget(event.input.command);
		// brook 11-11: show the real change, not the command. With a UI the command runs and its writes are asked about
		// right after (guardBashResult, undone unless Save); with no UI it is blocked before it runs.
		if (target && !canAsk(o.ctx)) return { block: true, reason: NO_UI };
		snapshotBashCall(event as any, roots, namedFiles(event.input.command, o.cwd));
	}
	return undefined;
}

const MAX = 1 << 20;
/** Files macOS writes on its own (Finder .DS_Store, AppleDouble ._x, Icon\r): not brook's memory, never undone or proposed. */
const OS_JUNK = /^(\.DS_Store|\._.*|Icon\r)$/;
type Snap = Map<string, { text: string; sha: string } | "big">;

/** Content of every protected file (dirs walked recursively; files over 1 MB recorded but not compared). */
export function snapshotProtected(roots = protectedRoots(), extra: string[] = []): Snap {
	const out: Snap = new Map();
	const add = (p: string) => {
		let st; try { st = statSync(p); } catch { return; }
		if (st.isDirectory()) { for (const e of readdirSync(p)) if (!OS_JUNK.test(e)) add(join(p, e)); return; }
		if (!st.isFile()) return;
		if (st.size > MAX) { out.set(p, "big"); return; }
		try { const text = readFileSync(p, "utf8"); out.set(p, { text, sha: sha(text) }); } catch {}
	};
	for (const d of roots.dirs) add(d);
	// The old proposals ledger (unused since 11-11) is never compared.
	for (const f of roots.files) if (basename(f) !== "memory-proposals.jsonl") add(f);
	for (const f of extra) if (!out.has(f)) add(f);
	return out;
}

// Snapshots taken at bash tool_call, keyed by toolCallId, consumed at tool_result.
const pending = new Map<string, { snap: Snap; command: string; extra: string[] }>();

/** Rule files (AGENTS.md, CLAUDE.md) a command names outside the memory dirs, so their before/after is compared too. */
export function namedFiles(command: string, cwd: string): string[] {
	const out = new Set<string>();
	for (const m of command.matchAll(/(?:^|[\s"'=>])((?:~|\.{0,2}\/|\/)?[\w.\/~-]*?(?:AGENTS|CLAUDE)\.md)\b/gi)) {
		const x = m[1].replace(/^~(?=\/|$)/, homedir());
		out.add(real(isAbsolute(x) ? x : resolve(cwd, x)));
	}
	return [...out];
}

/** The tool_call side of the process guard: snapshot protected files before any bash call runs. */
export function snapshotBashCall(event: { toolName: string; toolCallId?: string; input: any }, roots = protectedRoots(), extra: string[] = []): void {
	if (event.toolName !== "bash" || !event.toolCallId) return;
	pending.set(event.toolCallId, { snap: snapshotProtected(roots, extra), command: String(event.input?.command ?? ""), extra });
}

/** The tool_result side (brook 11-10): a process's writes to protected files are asked about now (11-11); undone unless Save. */
export async function guardBashResult(event: { toolName: string; toolCallId?: string; content?: any[]; isError?: boolean }, o: { dir: string; by: string; roots?: ReturnType<typeof protectedRoots>; ctx?: any; events?: any }): Promise<{ content: any[] } | undefined> {
	if (event.toolName !== "bash" || !event.toolCallId) return undefined;
	const was = pending.get(event.toolCallId); pending.delete(event.toolCallId);
	if (!was) return undefined;
	const now = snapshotProtected(o.roots ?? protectedRoots(), was.extra);
	const files: { path: string; before: string | null; after: string | null }[] = [];
	for (const [p, v] of now) {
		const b = was.snap.get(p);
		if (v === "big" || b === "big") continue;
		if (!b) files.push({ path: p, before: null, after: v.text });
		else if (b.sha !== v.sha) files.push({ path: p, before: b.text, after: v.text });
	}
	for (const [p, b] of was.snap) if (!now.has(p) && b !== "big") files.push({ path: p, before: b.text, after: null });
	if (!files.length) return undefined;
	const diff = files.map(f => `${tilde(f.path)}${f.after === null ? " (deleted)" : f.before === null ? " (new)" : ""}\n${lineDiff(f.before ?? "", f.after ?? "")}`).join("\n\n");
	const a = await askBrook(o.ctx, { id: event.toolCallId, question: `${o.by}'s command changed brook's memory or rules. Keep it?`, context: diff, events: o.events });
	const list = files.map(f => f.path).join(", ");
	if (a.kind === "save") return { content: [...(event.content ?? []), { type: "text", text: `\n\n[memory guard] brook saved this command's changes to ${list}.` }] };
	for (const f of files) {
		if (f.before === null) rmSync(f.path, { force: true });
		else { mkdirSync(dirname(f.path), { recursive: true }); writeFileSync(f.path, f.before); }
	}
	if (a.kind === "typed") return { content: [...(event.content ?? []), { type: "text", text: `\n\n[memory guard] This command changed brook's memory or rule files (${list}). Those writes were undone. ${typedText(event.toolCallId, a.text)}` }] };
	const why = a.kind === "noui" ? "this session cannot ask brook (no UI); ask him in your reply, with the exact change" : "brook chose Don't save";
	return { content: [...(event.content ?? []), { type: "text", text: `\n\n[memory guard] This command changed brook's memory or rule files (${list}). Those writes were undone: ${why}. Do not retry or work around this; continue your work.` }] };
}

export { sha as contentHash };
