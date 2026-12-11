// brook 12-10 (repo split, PR 2): phi-codex's config part: the Codex models it serves (for model version "newest") and
// the web search role (web search asks a Codex model).
// Listed in plugins/installed-config.ts.
import { piCatalog } from "../shared/pi-catalog.ts";
import type { ConfigPart } from "../core/config-nodes.ts";

export const config: ConfigPart = {
	roles: { search: { provider: "phi-codex", family: "sol", version: "newest" } },
	catalog: () => piCatalog("openai-codex").filter(m => !/^claude-/.test(m.id)).map(m => ({ provider: "phi-codex", id: m.id })),
};
