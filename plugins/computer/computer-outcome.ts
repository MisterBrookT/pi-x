import { type ScreenOperations, normalizeName } from "./computer-screen.ts";
import { TargetMismatchError, type ActTarget, type ScriptEvent } from "./computer-api.ts";

/** Above this share of changed lines, a diff is no cheaper than the outline: send it whole. */
const DIFF_FULL_RATIO = 0.4;

/**
 * What changed between two outlines, Codex-style: `+` added, `-` removed,
 * `~` changed (same ref, new content). Lines are matched by ref first, then by
 * content, so a renumbered but identical element is not reported as a change.
 * Falls back to the full outline when most of it changed.
 */
export const diffOutline = (before: string, after: string, id = "", ratio = DIFF_FULL_RATIO): string => {
	const parse = (outline: string) =>
		outline.split("\n").filter((l) => l.trim()).map((line) => {
			const m = /^\s*(@[a-z]\d+)\b\s*(.*)$/.exec(line);
			return { line: line.trim(), ref: m?.[1], body: (m ? m[2] : line).trim().replace(/\s+/g, " ") };
		});
	const a = parse(before);
	const b = parse(after);
	const byRef = new Map(a.filter((x) => x.ref).map((x) => [x.ref, x]));
	const bodies = new Map<string, number>();
	for (const x of a) bodies.set(x.body, (bodies.get(x.body) ?? 0) + 1);
	const out: string[] = [];
	const kept = new Set<string>();
	for (const x of b) {
		const old = x.ref ? byRef.get(x.ref) : undefined;
		if (old && old.body === x.body) { kept.add(x.ref ?? x.body); bodies.set(x.body, (bodies.get(x.body) ?? 1) - 1); continue; }
		if ((bodies.get(x.body) ?? 0) > 0) { bodies.set(x.body, (bodies.get(x.body) ?? 1) - 1); if (old) kept.add(old.ref ?? ""); continue; }
		if (old) { kept.add(old.ref ?? ""); out.push(`~ ${x.line}`); } else out.push(`+ ${x.line}`);
	}
	const afterBodies = new Map<string, number>();
	for (const x of b) afterBodies.set(x.body, (afterBodies.get(x.body) ?? 0) + 1);
	for (const x of a) {
		if (x.ref && kept.has(x.ref)) continue;
		if (x.ref && b.some((y) => y.ref === x.ref)) continue;
		if ((afterBodies.get(x.body) ?? 0) > 0) { afterBodies.set(x.body, (afterBodies.get(x.body) ?? 1) - 1); continue; }
		out.push(`- ${x.line}`);
	}
	if (out.length === 0) return `No visible change${id ? ` (state ${id})` : ""}; look() for the full outline.`;
	if (out.length > Math.max(3, b.length * ratio)) return after;
	return [`Changes${id ? ` in ${id}` : ""} (${out.length} of ${b.length} lines; look() for the full outline):`, ...out].join("\n");
};

export const clearDraft = async (screen: ScreenOperations, app?: string) => {
	await screen.keys(["cmd", "a"], app);
	await screen.keys(["backspace"], app);
};
export const hint = (near: string[]) => (near.length ? `; close matches: ${near.map((n) => JSON.stringify(n)).join(", ")}` : "");

/** Run the target check for an irreversible action, or refuse when it has none. */
export const checkTarget = async (
	target: ActTarget | undefined,
	summary: string,
	verify: (target: ActTarget) => Promise<string | undefined>,
): Promise<void> => {
	if (!target || (target.title === undefined && target.url === undefined)) {
		throw new TargetMismatchError(
			`Refusing an irreversible action without a target: ${summary}. Pass { target: { title } } (window or chat title) or { target: { url } } so the runtime can check what it acts on.`,
		);
	}
	const problem = await verify(target);
	if (problem) throw new TargetMismatchError(`Refused: ${problem}. Nothing was done: ${summary}`);
};

/** Exact title match against quoted labels of window, heading, or title-like rows in an AX outline. */
export const outlineHasTitle = (outline: string, title: string): boolean => {
	const want = normalizeName(title);
	return outline
		.split("\n")
		.filter((row) => /\b(window|heading|title|AXWindow|AXHeading|AXStaticText|statictext|webarea|AXWebArea)\b/i.test(row))
		.some((row) => [...row.matchAll(/"([^"]*)"/g)].some((m) => normalizeName(m[1]) === want));
};

/** Same page: exact match, or the page sits under the expected URL (path prefix, same origin). */
export const urlMatches = (href: string, want: string): boolean => {
	try {
		const a = new URL(href);
		const b = new URL(want);
		if (a.origin !== b.origin) return false;
		const base = b.pathname.endsWith("/") ? b.pathname : `${b.pathname}/`;
		return a.pathname === b.pathname || a.pathname.startsWith(base);
	} catch {
		return href === want;
	}
};

export const stringify = (value: unknown): string => {
	if (typeof value === "string") return value;
	try {
		return JSON.stringify(value) ?? String(value);
	} catch {
		return String(value);
	}
};

/** The backend appends `Evaluation value: <json>`; recover the value. */
export const extractEvaluationValue = (text: string): unknown => {
	const marker = "Evaluation value: ";
	const index = text.lastIndexOf(marker);
	if (index === -1) return undefined;
	const raw = text.slice(index + marker.length).trim();
	try {
		return JSON.parse(raw);
	} catch {
		return raw;
	}
};

export interface ScriptOutcome {
	value: unknown;
	events: ScriptEvent[];
	actions: number;
	error?: Error;
}

/**
 * Render a script run for the model: the returned value, the log, and a
 * compact trace so a failure is diagnosable without a second round trip.
 */
export const renderOutcome = (outcome: ScriptOutcome): string => {
	const lines: string[] = [];
	const logs = outcome.events.filter((event) => event.kind === "log");
	if (logs.length > 0) {
		lines.push("Log:");
		for (const entry of logs) lines.push(`  ${entry.name}`);
	}
	const trace = outcome.events.filter((event) => event.kind === "call");
	if (trace.length > 0) {
		lines.push(`Trace (${trace.length} calls, ${outcome.actions} actions):`);
		for (const entry of trace) lines.push(`  ${entry.name}${entry.detail ? ` ${entry.detail}` : ""}`);
	}
	if (outcome.error) {
		lines.push(`Error: ${outcome.error.message}`);
	} else {
		lines.push(`Result: ${outcome.value === undefined ? "undefined" : stringify(outcome.value)}`);
	}
	return lines.join("\n");
};
