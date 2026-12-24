// The session plugin's config part, `knobs.session.folderExceptions`: folders a started session may use outside its
// lead's folder, by folder and lead name. Default none; the user's own exceptions live in their config.
import { list, obj, str, type ConfigPart } from "../shared/config-nodes.ts";

export const config: ConfigPart = {
	knobs: {
		session: obj({
			folderExceptions: list(obj({
				cwd: str(/^\S/, "path", "the folder (~ allowed)"),
				lead: str(/^[\w.-]{1,40}$/, "name", "the lead session's name"),
			}, "an exception", true), "folders a started session may use outside its lead's folder"),
		}),
	},
	defaults: { knobs: { session: { folderExceptions: [] } } },
};
