// The update plugin's config part, `knobs.update`: when an open session takes a new version, and whether this Mac follows main.
// Listed in shared/config.ts.
import { bool, obj, oneOf, type ConfigPart } from "../shared/config-nodes.ts";

export interface UpdateKnobs { reload: "now" | "idle" | "off"; follow: boolean }

export const config: ConfigPart = {
	knobs: {
		update: obj({
			reload: oneOf(["now", "idle", "off"], "when an open session takes a new pi-x: \"now\" stops a turn, reloads and continues it; \"idle\" waits until nothing runs; \"off\" only by hand"),
			follow: bool("install every new commit of main by itself (scripts/follow.mjs); off = by hand with scripts/update.mjs"),
		}),
	},
	defaults: { knobs: { update: { reload: "idle", follow: false } satisfies UpdateKnobs } },
};
