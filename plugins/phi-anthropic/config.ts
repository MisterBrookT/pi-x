// brook 12-10 (repo split, PR 2): phi-anthropic's config part: the Claude models it serves (for model version "newest")
// and fast mode on its Anthropic Messages requests. Listed in plugins/installed-config.ts.
import { piCatalog } from "../shared/pi-catalog.ts";
import type { ConfigPart } from "../core/config-nodes.ts";

export const config: ConfigPart = {
	catalog: () => piCatalog("anthropic").filter(m => /^claude-/.test(m.id)).map(m => ({ provider: "phi-anthropic", id: m.id })),
	fastProviders: { "phi-anthropic": "anthropic" },
};
