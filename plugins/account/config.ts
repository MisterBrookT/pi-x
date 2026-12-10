// brook 12-10 (repo split, PR 2): account's config part: the `routing` section and the roles it routes (main, fallback).
// The base config merges it in through plugins/installed-config.ts.
import { bool, list, num, obj, oneOf, type ConfigPart, type Node } from "../core/config-nodes.ts";

export const ROUTING_NODE: Node = obj({
	provider: obj({
		auto_order: list(oneOf(["claude", "codex"], "a provider family"), "Auto's provider order (the first with a usable account)", { unique: true, min: 1 }),
		switch_when_locked_out: bool("a model brook picked locks its provider; true = move to the next provider when all its accounts are out"),
	}, undefined, true),
	account: obj({
		keep_while_working: bool("a session keeps its account (prompt cache)"),
		spread_new_session: bool("new sessions spread across accounts"),
		spread_new_subagent: bool("parallel subagents spread across accounts"),
		next_on_limit: bool("a limited account moves to the next one"),
		skip_below_percent: num(0, 100, "an account with less quota left than this is skipped"),
	}, undefined, true),
}, undefined, true);
export const ROUTING_DEFAULTS = {
	provider: { auto_order: ["claude", "codex"] as ("claude" | "codex")[], switch_when_locked_out: false },
	account: { keep_while_working: true, spread_new_session: true, spread_new_subagent: true, next_on_limit: true, skip_below_percent: 5 },
};
export const config: ConfigPart = {
	fields: { routing: ROUTING_NODE },
	defaults: { routing: ROUTING_DEFAULTS },
	roles: { main: { provider: "phi-anthropic", family: "opus", version: "newest" }, fallback: { provider: "phi-codex", family: "sol", version: "newest" } },
};
