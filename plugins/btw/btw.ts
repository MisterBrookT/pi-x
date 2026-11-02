/** /btw side chat: the parts that need no TUI (fork, tool loop, notes, layout), so they are testable. */
import { appendFile, mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";

export const BTW_NOTES = join(homedir(), ".pix", "btw-notes.md");
/** One line of the side chat as shown: a question, an answer (streamed), or a short tool note. */
export type Line = { kind: "q" | "a" | "tool" | "error"; text: string };

export const BTW_NOTE =
	"\n\n[/btw side chat] brook opened a side chat at this point of the job. The job keeps running elsewhere; you are a fork of it. " +
	"Nothing you say or do reaches the job. You may only read (read, grep, find, ls). Answer his questions briefly and plainly; " +
	"if he wants the job changed, tell him to press Esc and tell the agent.";

/** The fork: a copy of the session's model messages at the moment /btw opens, plus the reply being written now. */
export function forkMessages(sessionMessages: readonly any[], live?: string): any[] {
	const msgs = sessionMessages.map(m => structuredClone(m));
	if (live) msgs.push({ role: "assistant", content: [{ type: "text", text: live + "\n\n[still writing when the side chat opened]" }], api: "", provider: "", model: "", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: "stop", timestamp: Date.now() });
	// A request must end on a user turn; a trailing tool call without a result would be rejected, so cut back to a clean point.
	while (msgs.length && msgs.at(-1).role === "assistant" && msgs.at(-1).content?.some?.((b: any) => b.type === "toolCall")) msgs.pop();
	return msgs;
}

type Stream = AsyncIterable<any> & { result(): Promise<any> };
export type Turn = { stream: (messages: any[]) => Stream; tools: readonly { name: string; execute: (id: string, args: any, signal?: AbortSignal) => Promise<any> }[]; onLine: (l: Line) => void; onDelta: (s: string) => void; signal?: AbortSignal; maxSteps?: number };

/** One question in the fork: stream the answer, run read-only tool calls, repeat until a plain answer. Mutates `messages` (the fork only). */
export async function runTurn(messages: any[], q: string, o: Turn): Promise<void> {
	messages.push({ role: "user", content: [{ type: "text", text: q }], timestamp: Date.now() });
	for (let step = 0; step < (o.maxSteps ?? 8); step++) {
		const s = o.stream(messages);
		for await (const ev of s) if (ev.type === "text_delta") o.onDelta(ev.delta);
		const msg = await s.result();
		if (o.signal?.aborted) return;
		if (msg?.stopReason === "error" || msg?.stopReason === "aborted") throw new Error(msg.errorMessage || msg.stopReason);
		messages.push(msg);
		const calls = (msg?.content ?? []).filter((b: any) => b.type === "toolCall");
		if (!calls.length) return;
		for (const c of calls) {
			const tool = o.tools.find(t => t.name === c.name);
			o.onLine({ kind: "tool", text: `${c.name} ${shortArgs(c.arguments)}` });
			let content: any[], isError = false;
			try { if (!tool) throw new Error(`tool ${c.name} is not available in the side chat (read-only)`); content = (await tool.execute(c.id, c.arguments ?? {}, o.signal)).content; }
			catch (e) { content = [{ type: "text", text: String((e as Error).message) }]; isError = true; }
			messages.push({ role: "toolResult", toolCallId: c.id, toolName: c.name, content, isError, timestamp: Date.now() });
		}
	}
}
const shortArgs = (a: any) => { const v = a?.path ?? a?.pattern ?? a?.command ?? JSON.stringify(a ?? {}); return String(v).slice(0, 60); };

export async function saveNotes(lines: readonly Line[], session: string, path = BTW_NOTES, now = new Date()): Promise<number> {
	const qa: string[] = []; let n = 0;
	for (const l of lines) if (l.kind === "q") { qa.push(`**Q:** ${l.text}\n`); n++; } else if (l.kind === "a" && l.text) qa.push(`${l.text}\n`);
	if (!n) return 0;
	await mkdir(dirname(path), { recursive: true });
	await appendFile(path, `\n## ${now.toISOString().slice(0, 16).replace("T", " ")}  ${session}\n\n` + qa.join("\n"));
	return n;
}

export type Paint = { bar: (s: string) => string; q: (s: string) => string; dim: (s: string) => string };
const pad = (s: string, w: number) => s + " ".repeat(Math.max(0, w - visibleWidth(s)));
const plain = (s: string) => s.replace(/\*\*(.+?)\*\*/g, "$1").replace(/`([^`]+)`/g, "$1");

/** The conversation as wrapped screen lines. */
export function bodyLines(lines: readonly Line[], width: number, p: Paint): string[] {
	const out: string[] = [];
	const add = (s: string, f: (x: string) => string) => { for (const l of wrapTextWithAnsi(s, Math.max(10, width - 4))) out.push("  " + f(l)); };
	for (const l of lines) {
		if (l.kind === "q") { out.push(""); add(`› ${l.text}`, p.q); }
		else if (l.kind === "tool") add(`  ${l.text}`, p.dim);
		else if (l.kind === "error") add(l.text, p.dim);
		else add(plain(l.text || "…"), (x: string) => x);
	}
	if (!lines.length) { out.push(""); add("A fork of the job at this point. Ask anything; nothing here reaches the job. Esc ends it.", p.dim); }
	return out;
}

/** Scroll state: `top` is the first body line shown; `follow` keeps the bottom in view while answers stream. */
export type Scroll = { top: number; follow: boolean };
export function scrollBy(s: Scroll, delta: number, total: number, room: number): Scroll {
	const max = Math.max(0, total - room);
	const from = s.follow ? max : Math.min(s.top, max);
	const top = Math.max(0, Math.min(max, from + delta));
	return { top, follow: top >= max };
}

/** Full-screen layout: bar, conversation window, input box, job line. */
export function layout(o: { width: number; rows: number; body: string[]; input: string[]; job: string; note?: string; scroll: Scroll; paint: Paint }): { lines: string[]; room: number } {
	const { width: w, paint: p } = o;
	const right = o.note ? `${o.note}  ` : "Ctrl+S save  Esc end ";
	const bar = p.bar(pad(" btw: side chat (the job keeps running)", w - visibleWidth(right)) + right);
	const foot = [...o.input, "  " + p.dim(truncateToWidth(o.job, w - 2))];
	const room = Math.max(1, o.rows - 1 - foot.length);
	const max = Math.max(0, o.body.length - room);
	const top = o.scroll.follow ? max : Math.min(o.scroll.top, max);
	const view = o.body.slice(top, top + room);
	while (view.length < room) view.push("");
	if (!o.scroll.follow && top < max) view[room - 1] = p.dim(`  ↓ ${max - top} more lines (End or scroll down)`);
	return { lines: [bar, ...view, ...foot].map(l => truncateToWidth(l, w)), room };
}

/** Mouse reporting for regular (non-fullscreen) Pi, where the terminal owns the wheel: on only while /btw is open. */
export const MOUSE_ON = "\x1b[?1000h\x1b[?1006h", MOUSE_OFF = "\x1b[?1006l\x1b[?1000l";
/** An SGR mouse report: wheel lines (-3 up, +3 down), 0 for any other mouse event (swallowed), undefined for keys. */
export function wheel(data: string): number | undefined {
	const m = /^\x1b\[<(\d+);\d+;\d+[Mm]$/.exec(data);
	if (!m) return undefined;
	const b = Number(m[1]);
	if ((b & 64) === 0) return 0;
	return (b & 3) === 0 ? -3 : (b & 3) === 1 ? 3 : 0;
}
