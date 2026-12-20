// Auto routes over the session's role list in models.yaml. A test session has no role, so it is plain: tests set the
// `plain` list here, as `provider/id[:thinking]`; undefined deletes the key (the built-in default list applies).
import { mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
let clock = 1e9;
export function setAutoList(list, home = process.env.PHI_HOME) {
	mkdirSync(home, { recursive: true });
	const f = join(home, "models.yaml");
	let rest = "";
	try { rest = readFileSync(f, "utf8").replace(/^plain:[^\n]*\n(?:[ \t]+-[^\n]*\n|[ \t]*#[^\n]*\n)*/m, ""); } catch { /* new file */ }
	const head = list === undefined ? "" : list.length ? `plain:\n${list.map(k => `  - ${k}\n`).join("")}` : "plain: []\n";
	writeFileSync(f, head + rest);
	clock += 10; utimesSync(f, clock, clock);
}
