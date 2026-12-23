// Phi-only (read by Phi's config loader, core/installed.ts; plain Pi never loads it): account's config part: the `routing`
// section and the roles Auto falls back to when the scope names no model (main, fallback). The rule's keys and defaults
// are one spec in routing-spec.ts; this builds Phi's schema nodes from it.
import { bool, list, num, obj, str, type ConfigPart, type Node } from "../core/config-nodes.ts";
import { ROUTING_DEFAULTS, ROUTING_KEYS } from "./routing-spec.ts";

export { ROUTING_DEFAULTS };
export const ROUTING_NODE: Node = obj(Object.fromEntries(Object.entries(ROUTING_KEYS).map(([group, keys]) => [group,
	obj(Object.fromEntries(Object.entries(keys).map(([k, n]) => [k, n.kind === "bool" ? bool(n.what) : n.kind === "ids" ? list(str(/^[\w.-]{1,80}$/, "account id", "an account id"), n.what, { unique: true }) : num(n.lo, n.hi, n.what)])), undefined, true)])), undefined, true);
export const config: ConfigPart = {
	fields: { routing: ROUTING_NODE },
	defaults: { routing: ROUTING_DEFAULTS },
	roles: { main: { provider: "phi-anthropic", family: "opus", version: "newest" }, fallback: { provider: "phi-codex", family: "sol", version: "newest" } },
};
