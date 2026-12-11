// brook 2026-12-11 (plugins moved out of the base): the subagents plugin's config part, the `knobs.subagents` keys.
// The base config merges it in through core/installed-config.ts.
import { num, obj, oneOf, type ConfigPart } from "../core/config-nodes.ts";

export interface SubagentKnobs { model: "sonnet" | "same"; closeAfterSeconds: number }
export const SUBAGENT_DEFAULTS: SubagentKnobs = { model: "sonnet", closeAfterSeconds: 60 };

export const config: ConfigPart = {
	knobs: {
		subagents: obj({
			model: oneOf(["sonnet", "same"], "scout subagents' model: sonnet = the Sonnet of the parent's family, same = the parent's model; workers always use the parent's"),
			closeAfterSeconds: num(0, 86400, "a finished subagent row leaves the rows this long after it finished", true),
		}),
	},
	defaults: { knobs: { subagents: SUBAGENT_DEFAULTS } },
};

/** The subagents knobs of a read config. */
export const subagentKnobs = (knobs: object) => (knobs as { subagents: SubagentKnobs }).subagents;
