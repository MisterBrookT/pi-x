// @area tools @speed commit
// @passes-on-base the docs here name only existing paths today; the test guards against rot
// brook 2026-12-10 (text-to-checks): "Add one test that every path, script or npm command named in an AGENTS.md or doc
// exists, so the docs can't rot." Scans docs/**/*.md and plugins/**/README.md for backticked repo paths and
// `npm run <x>`; a path may be in this repo or in the linked base (`.base`), a script in this or the base package.json.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { dirname, join, relative } from "node:path";

const root = join(import.meta.dirname, "../..");
const walk = (d, out = []) => {
	for (const f of readdirSync(d)) {
		const p = join(d, f);
		const s = lstatSync(p);
		if (s.isSymbolicLink()) continue; // base plugins linked in: the base checks its own docs
		if (s.isDirectory()) { if (f !== "node_modules" && f !== ".base") walk(p, out); } else if (f.endsWith(".md")) out.push(p);
	}
	return out;
};
const docs = () => [join(root, "AGENTS.md"), ...walk(join(root, "docs")).filter(f => !f.endsWith("decisions.md")),
	...walk(join(root, "plugins")).filter(f => f.endsWith("README.md"))].filter(existsSync);
// brook 2026-12-11: the base is the one this checkout is linked to (plugins/core link), not always .base (the nightly links
// its own worktree), else the pinned dependency.
const base = existsSync(join(root, "plugins/core")) ? dirname(dirname(realpathSync(join(root, "plugins/core")))) : join(root, "node_modules/@brooktang/pi-x");
const TOP = /^(plugins|scripts|tests|docs|spec|\.github)\//;

test("every repo path and npm script named in docs/ and plugin READMEs exists (here or in the base)", () => {
	const pkg = p => existsSync(p) ? JSON.parse(readFileSync(p, "utf8")).scripts : {};
	const scripts = { ...pkg(join(base, "package.json")), ...pkg(join(root, "package.json")) }, bad = [];
	for (const f of docs()) for (const [, raw] of readFileSync(f, "utf8").matchAll(/`([^`\n]+)`/g)) {
		for (const tok of raw.split(/[\s,()]+/)) {
			const t = tok.replace(/:\d+(-\d+)?$/, "").replace(/[.;:]$/, "");
			if (TOP.test(t) && !/[<>*{}$…]/.test(t) && !existsSync(join(root, t)) && !existsSync(join(base, t))) bad.push(`${relative(root, f)}: ${t}`);
		}
		const m = raw.match(/^npm run ([\w:-]+)/);
		if (m && !(m[1] in scripts)) bad.push(`${relative(root, f)}: npm run ${m[1]}`);
	}
	assert.deepEqual(bad, []);
});
