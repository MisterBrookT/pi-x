// brook 2026-12-11 (plugins moved out of the base): the subagents plugin's config part, the `knobs.subagents` keys.
// The base config merges it in through core/installed-config.ts.
import { num, obj, oneOf, type ConfigPart } from "../core/config-nodes.ts";

import { SUBAGENT_DEFAULTS, SUBAGENT_THINKING } from "./defaults.ts";
export * from "./defaults.ts";

export const config: ConfigPart = {
	knobs: {
		subagents: obj({
			thinking: oneOf(SUBAGENT_THINKING, "worker and scout subagents' thinking level when their models.yaml entry has no :thinking; same = the parent's"),
			closeAfterSeconds: num(0, 86400, "a finished subagent row leaves the rows this long after it finished", true),
		}),
	},
	defaults: { knobs: { subagents: SUBAGENT_DEFAULTS } },
};

/** The subagents knobs of a read config. */
