// brook 12-06: the routing rule is one strict config section, `routing` in ~/.phi/config.json; the defaults live here.
// route-decide.ts interprets it and hard-codes no rule. An unknown, missing or wrong-typed key is refused with the key named.
import { readConfigStrict } from "../core/config.ts";

export type Family = "claude" | "codex";
const FAMILIES: Family[] = ["claude", "codex"];
export interface RoutingSpec {
	provider: { auto_order: Family[]; switch_when_locked_out: boolean };
	account: { keep_while_working: boolean; spread_new_session: boolean; spread_new_subagent: boolean; next_on_limit: boolean; skip_below_percent: number };
}
export const ROUTING_DEFAULTS: RoutingSpec = {
	provider: { auto_order: ["claude", "codex"], switch_when_locked_out: false },
	account: { keep_while_working: true, spread_new_session: true, spread_new_subagent: true, next_on_limit: true, skip_below_percent: 5 },
};
type Kind = "bool" | "percent" | "families";
const SCHEMA: Record<keyof RoutingSpec, Record<string, Kind>> = {
	provider: { auto_order: "families", switch_when_locked_out: "bool" },
	account: { keep_while_working: "bool", spread_new_session: "bool", spread_new_subagent: "bool", next_on_limit: "bool", skip_below_percent: "percent" },
};
const ok = (k: Kind, v: unknown) => k === "bool" ? typeof v === "boolean"
	: k === "percent" ? typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 100
	: Array.isArray(v) && v.length > 0 && v.every(f => FAMILIES.includes(f)) && new Set(v).size === v.length;
const want: Record<Kind, string> = { bool: "true or false", percent: "a number 0-100", families: `a list of ${FAMILIES.join(", ")} without repeats` };

/** The section checked against the schema. Throws naming the first bad key. */
export function parseRouting(raw: unknown): RoutingSpec {
	const obj = (v: unknown) => !!v && typeof v === "object" && !Array.isArray(v);
	if (!obj(raw)) throw new Error("config.json routing: must be an object with provider and account");
	for (const k of Object.keys(raw as object)) if (!(k in SCHEMA)) throw new Error(`config.json routing.${k}: unknown key`);
	for (const [group, keys] of Object.entries(SCHEMA)) {
		const g = (raw as any)[group];
		if (!obj(g)) throw new Error(`config.json routing.${group}: missing or not an object`);
		for (const k of Object.keys(g)) if (!(k in keys)) throw new Error(`config.json routing.${group}.${k}: unknown key`);
		for (const [k, kind] of Object.entries(keys)) {
			if (!(k in g)) throw new Error(`config.json routing.${group}.${k}: missing`);
			if (!ok(kind, g[k])) throw new Error(`config.json routing.${group}.${k}: must be ${want[kind]}`);
		}
	}
	return structuredClone(raw) as RoutingSpec;
}
/** config.json `routing`, or the defaults when the key is absent. A bad section throws. */
export function routingSpec(): RoutingSpec {
	const { data, bad } = readConfigStrict();
	if (bad) throw new Error("config.json is not valid JSON; fix it");
	return data.routing === undefined ? structuredClone(ROUTING_DEFAULTS) : parseRouting(data.routing);
}
