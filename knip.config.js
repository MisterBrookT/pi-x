// brook 2026-12-10 (repo split follow-up): the base's knip.json (pinned @brooktang/pi-x), minus the base's own paths.
// brook 2026-12-11: the base's feature plugins moved here. brook 2026-12-15: pi-subagents is an npm dependency again
// (no vendored backend, so no ignores for it).
import { readFileSync } from "node:fs";
const base = JSON.parse(readFileSync(new URL("./node_modules/@brooktang/pi-x/knip.json", import.meta.url), "utf8"));
// The base's own entry paths (subagents, remote, state, core) and its ignore lists are dropped; brook 2026-12-15: only
// what this repo needs is listed (knip reports no config hints).
const own = p => !/subagents|remote\/|^state|core\//.test(p);
export default {
	...base,
	entry: base.entry.filter(own),
	project: base.project.filter(own),
	ignoreBinaries: ["sips", "codex", "pdftotext", "pdfinfo"], // brook 12-20: scripts/paper-pages.mjs,
	ignoreDependencies: ["eslint", "typescript-eslint"],
};
