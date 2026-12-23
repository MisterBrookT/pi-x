// Phi-only: 4u's settings from the Phi config (config.json `foryou`, the model roles). The daemon, the hub and
// the replay script read them here; plain Pi has no such file and never imports this. brook 12-06: was ~/.phi/proactive/config.json.
import { configSection, readConfig } from "../core/config.ts";
import { installedConfig } from "../core/installed-config.ts";
import { modelFor } from "../shared/models.ts";
import { setMeAliases, type Config } from "./proactive.ts";
import type { ForyouSettings } from "./defaults.ts";

const catalog = () => installedConfig.flatMap(p => p.catalog?.() ?? []);
const role = (name: string) => modelFor(name, catalog(), readConfig().models);

export const foryouConfig = (): Config => {
	const c = configSection<ForyouSettings>("foryou");
	setMeAliases([c.me, ...c.meAliases]); // isMe and the meeting-todo star read the user's names from here
	return { ...c, model: role("4u-round") } as Config;
};
/** Used when the main model is out of quota (the cheap Haiku on brook's Claude subscription, through phi-anthropic). */
export const fallbackModel = (): string => role("helper-fallback");
/** The number of sources 4u watches (0 when the config is unreadable; the health check names that). */
export const watchingCount = (): number => { try { return configSection<ForyouSettings>("foryou").sources.length; } catch { return 0; } };
