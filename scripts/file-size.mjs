#!/usr/bin/env node
// brook 12-05: "every file at most 500 code lines". ESLint `max-lines` blocks new files over 500; old ones are in
// eslint-suppressions.json, which counts findings per rule and file, so an old file could still grow. This script keeps
// tests/file-size-baseline.json (file -> code lines, counted by ESLint's own max-lines rule) and fails when a listed file
// grows past its number. The nightly lowers the numbers (`--write`); a file back under 500 drops out.
//   node scripts/file-size.mjs [files...]   check (all listed files, or only these)
//   node scripts/file-size.mjs --write      record current counts: lower only, never raise, add files over 500
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";
import { MAX_LINES } from "../eslint.config.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
export const BASELINE = "tests/file-size-baseline.json";

/** Code lines per file, as max-lines counts them. -> {file: n}. */
export async function codeLines(files, cwd = root) {
	const eslint = new ESLint({ cwd, overrideConfigFile: join(root, "eslint.config.mjs"), overrideConfig: { rules: { "max-lines": ["error", { ...MAX_LINES, max: 0 }] } }, ruleFilter: ({ ruleId }) => ruleId === "max-lines" });
	const out = {}, present = files.filter(f => existsSync(join(cwd, f)));
	// lintFiles([]) lints the whole repo (7+ s): a commit with no baselined file must lint nothing here.
	if (!present.length) return out;
	for (const r of await eslint.lintFiles(present)) {
		const m = r.messages.find(x => x.ruleId === "max-lines")?.message.match(/\((\d+)\)/);
		out[r.filePath.slice(cwd.length).replace(/^\//, "")] = m ? Number(m[1]) : 0;
	}
	return out;
}

const read = cwd => JSON.parse(readFileSync(join(cwd, BASELINE), "utf8"));

/** -> list of "file: n > baseline" for listed files that grew. */
export async function check(only, cwd = root) {
	const base = read(cwd), files = Object.keys(base).filter(f => !only?.length || only.includes(f));
	const now = await codeLines(files, cwd);
	return files.filter(f => now[f] > base[f]).map(f => `${f}: ${now[f]} code lines > baseline ${base[f]} (a file over 500 may only shrink; split it)`);
}

/** Lower the numbers, drop files at or under the max, add new files over it (the ESLint error still blocks those). -> changed. */
export async function write(cwd = root, all) {
	const base = read(cwd), now = await codeLines(all ?? Object.keys(base), cwd), next = {};
	for (const [f, n] of Object.entries(now)) if (n > MAX_LINES.max && /\.(ts|mjs|js)$/.test(f)) next[f] = Math.min(n, base[f] ?? n);
	const sorted = Object.fromEntries(Object.entries(next).sort(([a], [b]) => a.localeCompare(b)));
	const changed = JSON.stringify(sorted) !== JSON.stringify(base);
	if (changed) writeFileSync(join(cwd, BASELINE), JSON.stringify(sorted, null, "\t") + "\n");
	return changed;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
	const args = process.argv.slice(2);
	if (args[0] === "--write") { console.log((await write(root, args.includes("--all") ? ["."] : undefined)) ? `${BASELINE} updated` : `${BASELINE} unchanged`); }
	else {
		const bad = await check(args);
		for (const b of bad) console.error(`FILE GREW: ${b}`);
		process.exit(bad.length ? 1 : 0);
	}
}
