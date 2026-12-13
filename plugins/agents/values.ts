// brook 12-13 (docs/agents.md): the engine's small value helpers: result schema check, `choose` conditions, `over` lookup,
// and plain `{{...}}` prompt templates (no code in config).
import type { Choice, ResultSchema } from "./config.ts";
import type { Edge } from "./graph.ts";
import { choiceEdge } from "./graph.ts";

interface Results { goal: string; results: Record<string, unknown>; last?: string }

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

const show = (v: unknown): string => v === undefined ? "" : typeof v === "string" ? v : JSON.stringify(v, null, 2);

/** `{{goal}}`, `{{item}}`, `{{state.field}}`, `{{state}}` (its whole result). */
export function render(tpl: string, r: Results, item?: unknown): string {
	return tpl.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_, k: string) => {
		if (k === "goal") return r.goal;
		if (k === "item") return show(item);
		if (k in r.results) return show(r.results[k]);
		return show(lookup(r, k));
	});
}
