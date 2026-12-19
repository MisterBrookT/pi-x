// brook 12-13 (docs/agents.md): the engine's small value helpers: result schema check, `choose` conditions, `over` lookup,
// and plain `{{...}}` prompt templates (no code in config).
import type { Choice, ResultSchema } from "./config.ts";
import type { Edge } from "./graph.ts";
import { choiceEdge } from "./graph.ts";

interface Results { goal: string; results: Record<string, unknown>; last?: string; items?: Record<string, unknown[]> }

const isType = (t: string, v: unknown): boolean => {
	if (t.endsWith("[]")) return Array.isArray(v) && v.every(x => isType(t.slice(0, -2), x));
	return typeof v === t;
};

/** Does a result match its schema? Fields not in the schema are allowed. */
export function checkResult(schema: ResultSchema, v: unknown): boolean {
	if (typeof v !== "object" || v === null || Array.isArray(v)) return false;
	const o = v as Record<string, unknown>;
	return Object.entries(schema).every(([k, t]) => t.endsWith("?") ? o[k] === undefined || o[k] === null || isType(t.slice(0, -1), o[k]) : isType(t, o[k]));
}

const path = (v: unknown, p: string): unknown => p.split(".").reduce<unknown>((o, k) => (o as Record<string, unknown> | null | undefined)?.[k], v);

/** The first branch whose `if` holds on the result (`field`, `!field`, `a.b`); `else` always holds. */
export function pickChoice(from: string, choices: Choice[], result: unknown): Edge | undefined {
	const c = choices.find(c => {
		if (!("if" in c)) return true;
		const neg = c.if.startsWith("!"), v = path(result, neg ? c.if.slice(1) : c.if);
		const truthy = Array.isArray(v) ? v.length > 0 : Boolean(v);
		return neg ? !truthy : truthy;
	});
	return c && choiceEdge(from, c);
}

/** A value by name: `state.field` from that state's result, else `field` of the last result. */
function lookup(r: Results, name: string): unknown {
	const [head, ...rest] = name.split(".");
	if (head && rest.length && head in r.results) return path(r.results[head], rest.join("."));
	return r.last ? path(r.results[r.last], name) : undefined;
}

/** A fan-out's items: the array at `over`; anything else is no items. */
export function resolveOver(r: Results, over: string): unknown[] {
	const v = lookup(r, over);
	return Array.isArray(v) ? v : [];
}

// brook 12-20 (paper-panel): values in a prompt read as plain text, not JSON: a list as `- x` lines, an object as `key: value`
// lines (a long or nested value under its key), a fan-out's results each under `### <its item>`.
const scalar = (v: unknown): boolean => v === null || typeof v !== "object";
function show(v: unknown): string {
	if (v === undefined) return "";
	if (v === null) return "(failed)";
	if (typeof v === "string") return v;
	if (scalar(v)) return String(v);
	if (Array.isArray(v)) return v.map(x => scalar(x) ? `- ${show(x)}` : `-\n${show(x)}`).join("\n");
	return Object.entries(v as Record<string, unknown>).filter(([, x]) => x !== undefined)
		.map(([k, x]) => scalar(x) && !(typeof x === "string" && x.includes("\n")) ? `${k}: ${show(x)}` : `${k}:\n${show(x)}`).join("\n");
}
const title = (item: unknown): string => typeof item === "string" ? item : JSON.stringify(item);
/** A fan-out's results, each under its item; other values as `show`. */
function showResult(r: Results, state: string, v: unknown): string {
	const items = r.items?.[state];
	if (!Array.isArray(v) || !items || items.length !== v.length) return show(v);
	return v.map((x, i) => `### ${title(items[i])}\n${show(x)}`).join("\n\n");
}

/** brook 12-20: a goal's named parts. A part is `Name: value`, where `Name` is one of GOAL_PARTS at the start of the goal,
 * of a line, or after a sentence end (". "); its value runs to the next part. `Paper: a/main.tex. Build: latexmk -pdf
 * main.tex. Pages: body <= 8` -> { Paper, Build, Pages }. A goal with no parts has none (`{{goal.X}}` is empty). */
// brook 12-20 (tools): only these names start a goal part, so "Note: ..." inside a Fixed or Aim stays in its part.
const GOAL_PARTS = ["Paper", "Build", "Pages", "Venue", "Fixed", "Aim"];
const PART_START = new RegExp(`(?:^|\\n|\\.\\s+)(${GOAL_PARTS.join("|")}):\\s`, "g");
export function goalParts(goal: string): Record<string, string> {
	const hits = [...goal.matchAll(PART_START)], out: Record<string, string> = {};
	hits.forEach((m, i) => {
		const from = m.index! + m[0].length, to = i + 1 < hits.length ? hits[i + 1]!.index! : goal.length;
		out[m[1]!] = goal.slice(from, to).trim().replace(/\.$/, "").trim();
	});
	return out;
}

/** `{{goal}}`, `{{goal.Name}}` (a goal part), `{{item}}`, `{{state.field}}`, `{{state}}` (its whole result; a fan-out's per item). */
export function render(tpl: string, r: Results, item?: unknown): string {
	return tpl.replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (_, k: string) => {
		if (k === "goal") return r.goal;
		if (k.startsWith("goal.")) return goalParts(r.goal)[k.slice(5)] ?? "";
		if (k === "item") return show(item);
		if (k in r.results) return showResult(r, k, r.results[k]);
		return show(lookup(r, k));
	});
}
