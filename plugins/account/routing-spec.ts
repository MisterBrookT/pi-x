// brook 12-06: the routing rule is one strict config section, `routing` in ~/.phi/config.json; its schema and defaults
// are account's config part (config.ts). route-decide.ts interprets it and hard-codes no rule. An unknown, missing or
// wrong-typed key is refused with the key named.
import { configSection } from "../core/config.ts";
import { check } from "../core/config-nodes.ts";
import { ROUTING_DEFAULTS, ROUTING_NODE } from "./config.ts";

export type RoutingSpec = typeof ROUTING_DEFAULTS;
/** A provider family with an account layer. */
export type Family = "claude" | "codex" | "google";
export { ROUTING_DEFAULTS };

/** The section checked against the schema. Throws naming the first bad key. */
export function parseRouting(raw: unknown): RoutingSpec {
	check(ROUTING_NODE, raw, "routing");
	return structuredClone(raw) as RoutingSpec;
}
/** config.json `routing`, or the defaults when the key is absent. A bad file throws. */
export const routingSpec = (): RoutingSpec => configSection<RoutingSpec>("routing");
