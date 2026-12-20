// brook 12-20 "one model rule everywhere": Auto's order is models.yaml `auto` (no longer settings.json enabledModels).
// Tests set it here: the list as `provider/id[:thinking]`; undefined deletes the key (the built-in default list applies).
import { mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
let clock = 1e9;
export function setAutoList(list, home = process.env.PHI_HOME) {
	mkdirSync(home, { recursive: true });
	const f = join(home, "models.yaml");
	let rest = "";
	try { rest = readFileSync(f, "utf8").replace(/^auto:[^\n]*\n(?:[ \t]+-[^\n]*\n|[ \t]*#[^\n]*\n)*/m, ""); } catch { /* new file */ }
	const head = list === undefined ? "" : list.length ? `auto:\n${list.map(k => `  - ${k}\n`).join("")}` : "auto: []\n";
	writeFileSync(f, head + rest);
	clock += 10; utimesSync(f, clock, clock);
}
