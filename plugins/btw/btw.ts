/** /btw side chat: the parts that need no TUI (context, history, notes, layout), so they are testable. */
import { appendFile, mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";

export const BTW_NOTES = join(homedir(), ".pix", "btw-notes.md");
export type Turn = { q: string; a: string; error?: boolean };

const text = (c: unknown): string => typeof c === "string" ? c : Array.isArray(c) ? c.filter((b: any) => b?.type === "text").map((b: any) => b.text).join("\n") : "";
const toolLine = (c: unknown): string[] => Array.isArray(c) ? c.filter((b: any) => b?.type === "toolCall").map((b: any) => `[tool ${b.name} ${JSON.stringify(b.arguments ?? {}).slice(0, 200)}]`) : [];

/** Read-only snapshot of the job: the recent user/assistant messages, tool calls in short, and the latest todo state. */
export function jobContext(entries: readonly any[], maxChars = 24_000): string {
	const parts: string[] = [];
	let todo: string | undefined;
	for (const e of entries) {
		if (e?.type !== "message" || !e.message) continue;
		const m = e.message;
		if (m.role === "user") parts.push(`USER: ${text(m.content)}`);
		else if (m.role === "assistant") { const t = text(m.content); parts.push([t && `ASSISTANT: ${t}`, ...toolLine(m.content)].filter(Boolean).join("\n")); }
		else if (m.role === "toolResult" && m.toolName === "todo") todo = text(m.content);
	}
	let body = parts.filter(Boolean).join("\n\n");
	if (body.length > maxChars) body = "…" + body.slice(-maxChars);
	return body + (todo ? `\n\nLATEST TODO STATE:\n${todo}` : "");
}

export const systemPrompt = (job: string, status: string) =>
	"You are a side chat (/btw) next to a coding agent that is busy on a job. brook asks you quick questions while the job runs. " +
	"You see a read-only snapshot of the job below. You cannot act, run tools, or change the job; nothing you say reaches it. " +
	"Answer briefly and plainly. If he asks you to change the job, say he should press Esc and tell the agent.\n\n" +
	`JOB STATUS: ${status || "idle"}\n\nJOB TRANSCRIPT (recent):\n${job || "(empty)"}`;

/** The side chat's own model messages: past Q&A plus the new question. Never the main session's messages. */
export const sideMessages = (turns: readonly Turn[], q: string) => [
	...turns.filter(t => !t.error).flatMap(t => [
		{ role: "user" as const, content: [{ type: "text" as const, text: t.q }], timestamp: 0 },
		{ role: "assistant" as const, content: [{ type: "text" as const, text: t.a }], api: "", provider: "", model: "", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: "stop" as const, timestamp: 0 },
	]),
	{ role: "user" as const, content: [{ type: "text" as const, text: q }], timestamp: Date.now() },
];

export async function saveNotes(turns: readonly Turn[], session: string, path = BTW_NOTES, now = new Date()): Promise<number> {
	const done = turns.filter(t => t.a && !t.error);
	if (!done.length) return 0;
	await mkdir(dirname(path), { recursive: true });
	await appendFile(path, `\n## ${now.toISOString().slice(0, 16).replace("T", " ")}  ${session}\n\n` + done.map(t => `**Q:** ${t.q}\n\n${t.a}\n`).join("\n"));
	return done.length;
}

export type Paint = { bar: (s: string) => string; q: (s: string) => string; dim: (s: string) => string; accent: (s: string) => string; border: (s: string) => string };
const pad = (s: string, w: number) => s + " ".repeat(Math.max(0, w - visibleWidth(s)));

/** Full-screen layout: bar, conversation (bottom-anchored, scrolled by `back` lines), input box, job line. */
export function layout(o: { width: number; rows: number; turns: readonly Turn[]; pending?: string; input: string[]; job: string; note?: string; back?: number; paint: Paint }): string[] {
	const { width: w, paint: p } = o;
	const bar = p.bar(pad(" btw: side chat (the job keeps running)", w - 32) + truncateToWidth(o.note ? `${o.note}  ` : "Ctrl+S save  Esc back to job ", 32, "", true).padStart(32));
	const body: string[] = [];
	const add = (s: string, f: (x: string) => string) => { for (const l of wrapTextWithAnsi(s, w - 4)) body.push("  " + f(l)); };
	for (const t of o.turns) { body.push(""); add(`› ${t.q}`, p.q); add((t.a || "…").replace(/\*\*(.+?)\*\*/g, "$1").replace(/`([^`]+)`/g, "$1"), t.error ? p.dim : (x: string) => x); }
	if (!o.turns.length) { body.push(""); add("Ask about the job while it keeps running. Nothing here reaches it.", p.dim); }
	const foot = [...o.input, "  " + p.dim(truncateToWidth(o.job, w - 2))];
	const room = Math.max(1, o.rows - 1 - foot.length);
	const end = Math.max(room, body.length - (o.back ?? 0));
	const view = body.slice(Math.max(0, end - room), end);
	while (view.length < room) view.push("");
	return [bar, ...view, ...foot].map(l => truncateToWidth(l, w));
}
