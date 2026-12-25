// brook 12-10 (repo split, PR 2): phi-anthropic's config part: the Claude models it serves (for model version "newest")
// and fast mode on its Anthropic Messages requests. Listed in shared/config.ts.
import { piCatalog } from "../shared/pi-catalog.ts";
import { PROVIDERS, bothNames } from "../shared/provider-ids.ts";
import type { ConfigPart } from "../shared/config-nodes.ts";

export const config: ConfigPart = {
	catalog: () => piCatalog("anthropic").filter(m => /^claude-/.test(m.id)).map(m => ({ provider: PROVIDERS.anthropic.current, id: m.id })),
	// Both names: phi's own core/fast-mode.ts looks the session's provider up as it is written.
	fastProviders: Object.fromEntries(bothNames(PROVIDERS.anthropic.current).map(id => [id, "anthropic" as const])),
};
