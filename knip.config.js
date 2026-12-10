// brook 2026-12-10 (repo split follow-up): the base's knip.json (pinned @brooktang/pi-x), minus the base's own paths.
import { readFileSync } from "node:fs";
const base = JSON.parse(readFileSync(new URL("./node_modules/@brooktang/pi-x/knip.json", import.meta.url), "utf8"));
const own = p => !/subagents|remote\/|^state/.test(p);
export default { ...base, entry: base.entry.filter(own), project: base.project.filter(own), ignore: [".base/**"], ignoreIssues: {}, ignoreDependencies: [...base.ignoreDependencies, "eslint", "typescript-eslint", "fast-check"] };
