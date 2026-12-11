/**
 * Context accounting: what is actually in the window, and who put it there.
 *
 * The number pi reports is a single total, which says a session is full but not
 * why. In practice one tool usually dominates — a few large file reads or
 * command outputs — and that is only visible when tool results are attributed
 * to the tool that produced them rather than lumped together as "messages".
 *
 * Sizes are estimates over the stored entries, not provider-billed tokens. They
 * are for judging proportion and deciding what to drop, not for billing.
 */

import { imageLabel, imageTokens, isImagePart } from "./image-tokens.ts";

const CHARS_PER_TOKEN = 3.7;

export const estimateTokens = (chars: number): number => Math.round(chars / CHARS_PER_TOKEN);

interface ContextSlice {
	/** Display label, such as "system prompt" or "read (tool results)". */
	label: string;
	tokens: number;
	/** Share of the counted context, 0..100. */
	percent: number;
	/** How many entries or items were folded into this slice. */
	count: number;
}

export interface ContextReport {
	slices: ContextSlice[];
	usedTokens: number;
	/** Model context window, when known. */
	windowTokens?: number;
	/** Share of the window used, 0..100, when the window is known. */
	percentUsed?: number;
	messageCount: number;
}

/** Size any stored value the way it contributes to a request. */
export const sizeOf = (value: unknown): number => {
	if (value === undefined || value === null) return 0;
	if (typeof value === "string") return value.length;
	// An image costs its billed tokens, not its base64 length (expressed in chars so totals stay one unit).
	if (isImagePart(value)) return Math.round(imageTokens(value) * CHARS_PER_TOKEN);
	if (Array.isArray(value) && value.some(isImagePart)) return value.reduce((sum: number, part) => sum + sizeOf(part), 0);
	try {
		return JSON.stringify(value)?.length ?? 0;
	} catch {
		// Cyclic or otherwise unserializable payloads still occupy space; do not
		// let one bad entry abort the whole report.
		return 0;
	}
};

interface EntryLike {
	type?: string;
	message?: {
		role?: string;
		toolName?: string;
		content?: unknown;
	};
	compactionSummary?: unknown;
	branchSummary?: unknown;
}

/** Group key for one entry, so tool results are attributed to their tool. */
const labelFor = (entry: EntryLike): string | undefined => {
	if (entry.type === "compaction") return "compaction summary";
	if (entry.type === "branch_summary") return "branch summary";
	if (entry.type !== "message") return undefined;
	const role = entry.message?.role;
	if (role === "toolResult") return `${entry.message?.toolName ?? "unknown"} (tool results)`;
	if (role === "user") return "your messages";
	if (role === "assistant") return "assistant messages";
	if (role === "toolCall") return "tool calls";
	return role ?? "other";
};

const entryChars = (entry: EntryLike): number => {
	if (entry.type === "compaction") return sizeOf(entry.compactionSummary);
	if (entry.type === "branch_summary") return sizeOf(entry.branchSummary);
	return sizeOf(entry.message?.content);
};

export interface ReportInput {
	entries: EntryLike[];
	/** Serialized system prompt, when the caller can read it. */
	systemPrompt?: string;
	/** Active tool schemas, which are re-sent on every request. */
	toolSchemaChars?: number;
	toolCount?: number;
	windowTokens?: number;
}

export const buildReport = (input: ReportInput): ContextReport => {
	const groups = new Map<string, { chars: number; count: number }>();
	const add = (label: string, chars: number, count = 1) => {
		const current = groups.get(label) ?? { chars: 0, count: 0 };
		groups.set(label, { chars: current.chars + chars, count: current.count + count });
	};

	// Fixed prefix first: it is present on every request regardless of history.
	if (input.systemPrompt) add("system prompt", input.systemPrompt.length);
	if (input.toolSchemaChars) add("tool schemas", input.toolSchemaChars, input.toolCount ?? 1);

	let messageCount = 0;
	for (const entry of input.entries) {
		const label = labelFor(entry);
		if (!label) continue;
		if (entry.type === "message") messageCount += 1;
		add(label, entryChars(entry));
	}

	const rows = [...groups.entries()].map(([label, value]) => ({
		label,
		tokens: estimateTokens(value.chars),
		count: value.count,
	}));
	const usedTokens = rows.reduce((sum, row) => sum + row.tokens, 0);
	const slices = rows
		.map((row) => ({ ...row, percent: usedTokens === 0 ? 0 : (row.tokens / usedTokens) * 100 }))
		.sort((a, b) => b.tokens - a.tokens || a.label.localeCompare(b.label));

	return {
		slices,
		usedTokens,
		messageCount,
		windowTokens: input.windowTokens,
		percentUsed: input.windowTokens ? (usedTokens / input.windowTokens) * 100 : undefined,
	};
};

/** Proportional bar; width is in characters. */
export const bar = (percent: number, width = 24): string => {
	const filled = Math.max(0, Math.min(width, Math.round((percent / 100) * width)));
	return "█".repeat(filled) + "░".repeat(width - filled);
};

const compact = (tokens: number): string =>
	tokens >= 1000 ? `${(tokens / 1000).toFixed(tokens >= 10_000 ? 0 : 1)}k` : String(tokens);

export const renderReport = (report: ContextReport, measured?: { tokens: number | null; contextWindow: number } | null): string => {
	// 11-15 (learn): the footer shows Pi's measured count (the provider's last reported input), /context showed its own
	// char estimate, so the two disagreed (8.5k vs 11.2k). The head line now uses the footer's number; the split below
	// stays an estimate and says so.
	const counted = report.usedTokens;
	const real = measured?.tokens != null && measured.contextWindow > 0;
	if (real) report = { ...report, windowTokens: measured!.contextWindow, percentUsed: (measured!.tokens! / measured!.contextWindow) * 100, usedTokens: measured!.tokens! };
	// learn 11-15: the head never exceeds the measured number; the estimate shows only when it is >20% off.
	const est = real && Math.abs(counted - measured!.tokens!) > 0.2 * measured!.tokens! ? `\nEstimated from the stored text: ${compact(counted)} (the split below uses it).` : "";
	const head = (report.windowTokens
		? `${compact(report.usedTokens)} of ${compact(report.windowTokens)} tokens, ${report.percentUsed.toFixed(1)}% of the window`
		: `${compact(report.usedTokens)} tokens in context`) + est;
	// The largest contributor is the one worth acting on, and it is usually a
	// single tool rather than the conversation itself.
	const top = report.slices[0];
	const advice =
		report.percentUsed !== undefined && report.percentUsed >= 100
			? [`Over the window. Compact the session; ${top?.label ?? "history"} is the largest contributor.`]
			: report.percentUsed !== undefined && report.percentUsed >= 80 && top
				? [`Nearly full. ${top.label} is ${top.percent.toFixed(0)}% of what is in context.`]
				: [];
	const width = Math.max(0, ...report.slices.map((slice) => slice.label.length));
	const lines = report.slices
		// Rows that round to nothing add noise without changing a decision.
		.filter((slice) => slice.percent >= 0.1)
		.map(
			(slice) =>
				`${slice.label.padEnd(width)}  ${bar(slice.percent, 20)} ${slice.percent.toFixed(1).padStart(5)}%  ${compact(slice.tokens).padStart(6)}`,
		);
	const hidden = report.slices.length - lines.length;
	return [
		head,
		`${report.messageCount} messages`,
		"",
		...lines,
		...(hidden > 0 ? [`${hidden} smaller ${hidden === 1 ? "entry" : "entries"} below 0.1%`] : []),
		...(advice.length ? ["", ...advice] : []),
	].join("\n");
};

/** One readable part of the context: a prompt section, a tool schema, memory, or messages from one source. */
export interface ContextPart {
	/** Stable name used by `/context <id>`, such as "prompt/rules" or "messages/read". */
	id: string;
	chars: number;
	tokens: number;
	/** Entries folded into this part (messages) or 1. */
	count: number;
	text: string;
}

export interface PartsInput {
	systemPrompt?: string;
	tools?: { name: string; description?: string; parameters?: unknown }[];
	injected?: { name: string; text: string }[];
	entries: EntryLike[];
}

const slug = (value: string): string => value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "part";

const plain = (value: unknown): string => {
	if (value === undefined || value === null) return "";
	if (typeof value === "string") return value;
	if (isImagePart(value)) return imageLabel(value);
	if (Array.isArray(value)) return value.map((part) => (part?.type === "text" && typeof part.text === "string" ? part.text : plain(part))).join("\n");
	try { return JSON.stringify(value, null, 2) ?? ""; } catch { return String(value); }
};

const messageKey = (entry: EntryLike): string | undefined => {
	if (entry.type === "compaction" || entry.type === "branch_summary") return "summary";
	if (entry.type !== "message") return undefined;
	const role = entry.message?.role;
	if (role === "toolResult") return slug(entry.message?.toolName ?? "unknown");
	if (role === "user") return "you";
	return slug(role ?? "other");
};

/** Every part of the window in request order, each with its full text. */
export const buildParts = (input: PartsInput): ContextPart[] => {
	const parts: ContextPart[] = [];
	const used = new Map<string, number>();
	const add = (id: string, text: string, count = 1, chars = text.length) => {
		const n = (used.get(id) ?? 0) + 1;
		used.set(id, n);
		const unique = n === 1 ? id : `${id}-${n}`;
		parts.push({ id: unique, chars, tokens: estimateTokens(chars), count, text });
	};
	// The prompt splits at markdown headings, so each section (rules, skills, project files) has its own size.
	let title = "intro";
	let lines: string[] = [];
	const flush = () => { if (lines.join("").trim()) add(`prompt/${slug(title)}`, lines.join("\n").trim()); lines = []; };
	// 11-15 (learn): headings only exist inside AGENTS.md, so Pi's own blocks (<skills>, <cwd>, <tools>...) were counted
	// under the last AGENTS.md heading. An opening tag at line start begins a section too. A heading alone with nothing
	// under it ("# AGENTS.md" right before "## Setup") is not its own part; it joins the next one.
	const onlyHeading = () => lines.filter(l => l.trim()).every(l => /^#{1,6}\s|^<[a-z][a-z0-9_-]*(\s[^>]*)?>\s*$/i.test(l));
	for (const line of (input.systemPrompt ?? "").split("\n")) {
		const heading = /^#{1,6}\s+(.+)/.exec(line), tag = /^<([a-z][a-z0-9_-]*)(?:\s[^>]*)?>/i.exec(line);
		const next = heading?.[1] ?? tag?.[1];
		if (next) { if (!(lines.length && onlyHeading())) flush(); title = next; }
		lines.push(line);
	}
	flush();
	for (const tool of input.tools ?? []) add(`tool/${tool.name}`, JSON.stringify({ name: tool.name, description: tool.description ?? "", input_schema: tool.parameters ?? {} }, null, 2));
	for (const section of input.injected ?? []) add(`memory/${slug(section.name)}`, section.text);
	const groups = new Map<string, string[]>(), sizes = new Map<string, number>();
	for (const entry of input.entries) {
		const key = messageKey(entry);
		if (!key) continue;
		const body = entry.type === "compaction" ? plain(entry.compactionSummary) : entry.type === "branch_summary" ? plain(entry.branchSummary) : plain(entry.message?.content);
		groups.set(key, [...(groups.get(key) ?? []), body]);
		sizes.set(key, (sizes.get(key) ?? 0) + entryChars(entry));
	}
	for (const [key, bodies] of groups) add(`messages/${key}`, bodies.join("\n\n---\n\n"), bodies.length, sizes.get(key));
	return parts;
};

/** The parts list: one line per part, largest first within the request order kept by the id prefix. */
export const renderParts = (parts: ContextPart[]): string => {
	const width = Math.max(0, ...parts.map((part) => part.id.length));
	return parts
		.map((part) => `${part.id.padEnd(width)}  ${compact(part.tokens).padStart(6)} tok${part.count > 1 ? `  ×${part.count}` : ""}`)
		.join("\n");
};
