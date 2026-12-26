#!/usr/bin/env node
// The provider names in Pi's settings.json and models.yaml, phi-* to pi-* or back (the rename, tools 2026-12-26):
//   node scripts/rename-config.mjs <pi|phi> [--write] [file...]   prints each change; --write saves. No file = the ones in use.
// Changes only whole provider names (anthropic, codex, auto) that start a quoted value or a yaml list item. Only Node's own modules:
// going back (update.mjs --back) must work when nothing else does.
import { existsSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const names = (which, ids = "anthropic|codex|auto") => new RegExp(`(["']|^\\s*-\\s+|:\\s+)(${which})-(${ids})(?=["'/\\s]|$)`, "gm");
/** What `pi` renames: the names listed as pi-* (plugins/shared/provider-ids.ts); Codex is still phi-codex. `phi` undoes all three. */
const LISTED = "anthropic|auto";

/** The files that name a provider, those that exist. */
export function configFiles(env = process.env) {
	const home = env.HOME || homedir(), agent = env.PI_CODING_AGENT_DIR || join(home, ".pi/agent");
	return [...new Set([join(agent, "settings.json"), join(agent, "models.yaml"), join(env.PHI_HOME || join(home, ".phi"), "models.yaml")])].filter(f => existsSync(f));
}
/** The provider names of ours that `text` uses; a comment line does not count. */
export const namesIn = text => [...new Set([...text.replace(/^\s*#.*$/gm, "").matchAll(names("phi|pi"))].map(m => `${m[2]}-${m[3]}`))].sort();
export const renamed = (text, to) => text.replace(to === "pi" ? names("phi", LISTED) : names("pi"), `$1${to}-$3`);

function main(args) {
	const write = args.includes("--write"), [to, ...given] = args.filter(a => a !== "--write"), files = given.length ? given : configFiles();
	if (!["pi", "phi"].includes(to) || given.some(f => f.startsWith("--"))) { console.error("usage: rename-config.mjs <pi|phi> [--write] [file...]"); process.exitCode = 2; return; }
	for (const f of files) {
		const path = realpathSync(f), before = readFileSync(path, "utf8"), after = renamed(before, to); // a link stays a link
		const b = after.split("\n"), changed = before.split("\n").flatMap((l, i) => l === b[i] ? [] : [`  ${i + 1}: ${l.trim()}  ->  ${b[i].trim()}`]);
		if (path.endsWith(".json")) JSON.parse(after);
		console.log([`${path}: ${changed.length} lines${write ? "" : " (not saved)"}`, ...changed].join("\n"));
		if (write && changed.length) { writeFileSync(`${path}.tmp`, after, { mode: statSync(path).mode }); renameSync(`${path}.tmp`, path); }
	}
}
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) main(process.argv.slice(2));
