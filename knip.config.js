// brook 2026-12-10 (repo split follow-up): the base's knip.json (pinned @brooktang/pi-x), minus the base's own paths.
// brook 2026-12-11: the base's feature plugins moved here, with the vendored pi-subagents backend (upstream code: its
// unused exports and files are not ours to trim).
import { readFileSync } from "node:fs";
const base = JSON.parse(readFileSync(new URL("./node_modules/@brooktang/pi-x/knip.json", import.meta.url), "utf8"));
const own = p => !/subagents|remote\/|^state/.test(p);
const backend = "plugins/subagents/backend";
export default {
	...base,
	entry: [...base.entry.filter(own), `${backend}/index.js`, `${backend}/src/**/*.{ts,js,mjs,cjs}`, `${backend}/*.{mjs,cjs}`],
	project: [...base.project.filter(own), `${backend}/**/*.{ts,js,mjs,cjs}`],
	ignore: [".base/**", `${backend}/**/*.d.ts`],
	ignoreIssues: { [`${backend}/**`]: ["exports", "types", "files", "duplicates", "unlisted"] },
	ignoreDependencies: [...base.ignoreDependencies, "eslint", "typescript-eslint", "fast-check"],
};
