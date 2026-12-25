// account's config part (shared/config.ts): the `accounts` list, the `routing` section and the roles Auto falls back to when
// the scope names no model (main, fallback). The rule's keys and defaults are one spec in routing-spec.ts; this builds the
// schema nodes from it.
import { PROVIDERS } from "../shared/provider-ids.ts";
import { bool, list, num, obj, oneOf, str, type ConfigPart, type Node } from "../shared/config-nodes.ts";
import { ROUTING_DEFAULTS, ROUTING_KEYS } from "./routing-spec.ts";

export { ROUTING_DEFAULTS };
export const ROUTING_NODE: Node = obj(Object.fromEntries(Object.entries(ROUTING_KEYS).map(([group, keys]) => [group,
	obj(Object.fromEntries(Object.entries(keys).map(([k, n]) => [k, n.kind === "bool" ? bool(n.what) : n.kind === "ids" ? list(str(/^[\w.-]{1,80}$/, "account id", "an account id"), n.what, { unique: true }) : num(n.lo, n.hi, n.what)])), undefined, true)])), undefined, true);
const ACCOUNTS_NODE = list(obj({
	id: str(/^[a-z0-9][a-z0-9_-]{0,39}$/i, "id", "the account id"),
	label: str(/^.{1,80}$/, "text", "the name shown (absent = the id)"),
	email: str(/^[^@\s]+@[^@\s]+$/, "email", "the login it must be signed in as"),
	provider: oneOf(["claude", "codex"], "which login family (absent = claude)"),
	configDir: str(/^\S/, "path", "Claude Code config dir (CLAUDE_CONFIG_DIR)"),
	dir: str(/^\S/, "path", "Codex home (CODEX_HOME)"),
	disabled: bool("true = not routed"),
}), "the logins Phi routes across; one left out is not routed (accounts-cli is the only code that edits it)");
export const config: ConfigPart = {
	fields: { accounts: ACCOUNTS_NODE, routing: ROUTING_NODE },
	defaults: { accounts: [{ id: "own", label: "brook" }], routing: ROUTING_DEFAULTS },
	roles: { main: { provider: PROVIDERS.anthropic.current, family: "opus", version: "newest" }, fallback: { provider: PROVIDERS.codex.current, family: "sol", version: "newest" } },
};
