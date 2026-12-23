// brook 12-06: the routing rule is one strict config section, `routing`: in the Phi app ~/.phi/config.json, in plain Pi
// <agent dir>/extensions/account/config.json. This is its one spec: the keys, their kinds and defaults. config.ts (Phi's
// config part) builds Phi's schema nodes from it; parseRouting() checks a raw section against it with no Phi code.
// route-decide.ts interprets it and hard-codes no rule. An unknown, missing or wrong-typed key is refused with the key named.
import { readRouting } from "./store.ts";

/** A provider family with an account layer. */
export type Family = "claude" | "codex" | "google";
type Kind = { kind: "bool"; what: string } | { kind: "num"; lo: number; hi: number; what: string } | { kind: "ids"; what: string };
export const ROUTING_KEYS: Record<"provider" | "account", Record<string, Kind>> = {
	provider: {
		switch_when_locked_out: { kind: "bool", what: "a model brook picked locks its provider; true = move to the next provider when all its accounts are out" },
	},
	account: {
		keep_while_working: { kind: "bool", what: "a session keeps its account (prompt cache)" },
		spread_new_session: { kind: "bool", what: "new sessions spread across accounts" },
		spread_new_subagent: { kind: "bool", what: "parallel subagents spread across accounts" },
		next_on_limit: { kind: "bool", what: "a limited account moves to the next one" },
		skip_below_percent: { kind: "num", lo: 0, hi: 100, what: "an account with less quota left than this is skipped" },
		prefer_first: { kind: "ids", what: "account ids tried before the others of their provider (in this order), above stickiness and spread" },
		prefer_last: { kind: "ids", what: "account ids tried after the others of their provider, only when nothing else is usable" },
	},
};
export const ROUTING_DEFAULTS = {
	provider: { switch_when_locked_out: false },
	account: { keep_while_working: true, spread_new_session: true, spread_new_subagent: true, next_on_limit: true, skip_below_percent: 5, prefer_first: [] as string[], prefer_last: [] as string[] },
};
export type RoutingSpec = typeof ROUTING_DEFAULTS;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const bad = (path: string, why: string): never => { throw new Error(`config.json ${path}: ${why}`); };

function checkKey(path: string, n: Kind, v: unknown): void {
	if (v === undefined) { if (n.kind === "ids") return; bad(path, "missing"); } // the id lists are optional (default [])
	const ok = n.kind === "bool" ? typeof v === "boolean" : n.kind === "ids" ? Array.isArray(v) && v.every(x => typeof x === "string" && /^[\w.-]{1,80}$/.test(x))
		: typeof v === "number" && Number.isFinite(v) && v >= n.lo && v <= n.hi;
	if (!ok) bad(path, `must be ${n.kind === "bool" ? "true or false" : n.kind === "ids" ? "a list of account ids" : `a number ${n.lo}-${n.hi}`}`);
}
function checkGroup(group: string, keys: Record<string, Kind>, g: unknown): void {
	if (g === undefined) bad(`routing.${group}`, "missing");
	if (!isObj(g)) bad(`routing.${group}`, "must be an object");
	const obj = g as Record<string, unknown>;
	for (const k of Object.keys(obj)) if (!(k in keys)) bad(`routing.${group}.${k}`, "unknown key");
	for (const [k, n] of Object.entries(keys)) checkKey(`routing.${group}.${k}`, n, obj[k]);
}
/** The section checked against the spec. Throws naming the first bad key. */
export function parseRouting(raw: unknown): RoutingSpec {
	if (!isObj(raw)) bad("routing", "must be an object");
	const section = raw as Record<string, unknown>;
	for (const k of Object.keys(section)) if (!(k in ROUTING_KEYS)) bad(`routing.${k}`, "unknown key");
	for (const [group, keys] of Object.entries(ROUTING_KEYS)) checkGroup(group, keys, section[group]);
	const out = structuredClone(raw) as RoutingSpec;
	out.account.prefer_first ??= []; out.account.prefer_last ??= [];
	return out;
}
/** The configured `routing`, or the defaults when the key is absent. A bad file throws. */
export const routingSpec = (): RoutingSpec => {
	const raw = readRouting();
	return raw === undefined ? structuredClone(ROUTING_DEFAULTS) : parseRouting(raw);
};
