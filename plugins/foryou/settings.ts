// 4u's settings (config.json `foryou`, the model roles). The daemon, the hub and the replay script read them here.
// brook 12-06: was ~/.phi/proactive/config.json.
import { readConfig } from "../shared/config.ts";
import { modelFor } from "../shared/models.ts";
import { setMeAliases, type Config } from "./proactive.ts";

export const foryouConfig = (): Config => {
	const c = readConfig().foryou;
	setMeAliases([c.me, ...c.meAliases]); // isMe and the meeting-todo star read the user's names from here
	return { ...c, model: modelFor("4u-round") } as Config;
};
/** Used when the main model is out of quota (the cheap Haiku on brook's Claude subscription, through phi-anthropic). */
export const fallbackModel = (): string => modelFor("helper-fallback");
/** The number of sources 4u watches (0 when the config is unreadable; the health check names that). */
export const watchingCount = (): number => { try { return readConfig().foryou.sources.length; } catch { return 0; } };
