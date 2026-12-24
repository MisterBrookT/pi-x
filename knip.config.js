// brook 2026-12-10 (repo split follow-up): the base's knip.json (pinned @brooktang/pi-x), minus the base's own paths.
// brook 2026-12-11: the base's feature plugins moved here. brook 2026-12-15: pi-subagents is an npm dependency again
// (no vendored backend, so no ignores for it).
import { readFileSync } from "node:fs";
const base = JSON.parse(readFileSync(new URL("./.base/knip.json", import.meta.url), "utf8"));
// The base's own entry paths (subagents, remote, state, core) and its ignore lists are dropped; brook 2026-12-15: only
// what this repo needs is listed (knip reports no config hints).
const own = p => !/subagents|remote\/|^state|core\//.test(p);
export default {
	...base,
	// Phi discovers these adapters by filename, not through the native Pi graph.
	entry: [...base.entry.filter(own), "plugins/*/host.ts"],
	project: base.project.filter(own),
	ignoreBinaries: ["sips", "codex"],
	ignoreDependencies: ["eslint", "typescript-eslint", "typescript-native"],
};
