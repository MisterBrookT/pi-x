// tools 2026-12-26: npm run test:standalone, also a CI step, started 13 test files without tests/helpers/hermetic.mjs, so they had the
// real home. scripts/test.mjs asks this before every run and refuses while a command of the repo starts tests without the preload.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** `node ... --test` commands in a text (a package script, a workflow, a README) that lack the preload. */
export const bareCommands = text => text.split("\n").flatMap(l => l.match(/\bnode\b[^"'`|;&]*\s--test\b/g) ?? []).filter(c => !c.includes("hermetic.mjs"));
/** A script that spawns `--test` itself must take the preload from test-run.mjs or ratchet.mjs. */
const bareSpawn = text => /"--test"/.test(text) && !/\b(hermeticArgs|suitePreload)\b/.test(text);

/** -> ["<file>: <what>"], empty when every way to start tests has the preload. */
export function withoutPreload(root) {
	const list = dir => existsSync(join(root, dir)) ? readdirSync(join(root, dir), { recursive: true }).map(f => join(dir, String(f))) : [];
	const read = f => existsSync(join(root, f)) ? readFileSync(join(root, f), "utf8") : "";
	return [
		...["package.json", "README.md", ...list(".github").filter(f => /\.ya?ml$/.test(f))].flatMap(f => bareCommands(read(f)).map(c => `${f}: ${c}`)),
		...list("scripts").filter(f => /\.[mc]?js$/.test(f) && f !== join("scripts", "preload-check.mjs") && bareSpawn(read(f))).map(f => `${f}: spawns "--test"`),
	];
}
