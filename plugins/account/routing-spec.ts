// brook 12-06: the routing rule is one strict config section, `routing` in ~/.phi/config.json (core/config-schema.ts); the
// defaults are config-defaults.json. route-decide.ts interprets it and hard-codes no rule. An unknown, missing or
// wrong-typed key is refused with the key named.
import { configDefaults, readConfig, type PhiConfig } from "../core/config.ts";
import { check, SCHEMA } from "../core/config-schema.ts";

export type RoutingSpec = PhiConfig["routing"];
export type Family = RoutingSpec["provider"]["auto_order"][number];
export const ROUTING_DEFAULTS: RoutingSpec = configDefaults().routing;

/** The section checked against the schema. Throws naming the first bad key. */
export function parseRouting(raw: unknown): RoutingSpec {
	check((SCHEMA as { fields: Record<string, any> }).fields.routing, raw, "routing");
	return structuredClone(raw) as RoutingSpec;
}
/** config.json `routing`, or the defaults when the key is absent. A bad file throws. */
export const routingSpec = (): RoutingSpec => readConfig().routing;
