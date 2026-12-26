// @area tools @speed commit
// @passes-on-base the docs here name only existing paths today; the test guards against rot
// brook 2026-12-10 (text-to-checks): "Add one test that every path, script or npm command named in an AGENTS.md or doc
// exists, so the docs can't rot." Scans docs/**/*.md and plugins/**/README.md for backticked repo paths and
// `npm run <x>`; a path may be in this repo or in the linked base (`.base`), a script in this or the base package.json.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, globSync, lstatSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { affected, SMOKE } from "../../scripts/test-select.mjs";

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
const docs = () => [join(root, "AGENTS.md"), join(root, "README.md"), ...walk(join(root, "docs")).filter(f => !f.endsWith("decisions.md")),
	...walk(join(root, "plugins")).filter(f => f.endsWith("README.md"))].filter(existsSync);
// brook 2026-12-11: the base is the one this checkout is linked to (plugins/core link), not always .base (the nightly links
// its own worktree), else the pinned dependency.
const base = existsSync(join(root, "plugins/core")) ? dirname(dirname(realpathSync(join(root, "plugins/core")))) : join(root, ".base");
const TOP = /^(plugins|scripts|tests|docs|spec|\.github)\//;

const there = t => [root, base].some(d => t.includes("*") ? globSync(t, { cwd: d }).length : existsSync(join(d, t)));

test("every repo path and npm script named in docs/ and plugin READMEs exists (here or in the base)", () => {
	const pkg = p => existsSync(p) ? JSON.parse(readFileSync(p, "utf8")).scripts : {};
	const scripts = { ...pkg(join(base, "package.json")), ...pkg(join(root, "package.json")) }, bad = [];
	for (const f of docs()) for (const [, raw] of readFileSync(f, "utf8").matchAll(/`([^`\n]+)`/g)) {
		for (const tok of raw.split(/[\s,()]+/)) {
			const t = tok.replace(/:\d+(-\d+)?$/, "").replace(/[.;:]$/, "");
			if (TOP.test(t) && !/[<>{}$…]/.test(t) && !there(t)) bad.push(`${relative(root, f)}: ${t}`);
		}
		const m = raw.match(/^npm run ([\w:-]+)/);
		if (m && !(m[1] in scripts)) bad.push(`${relative(root, f)}: npm run ${m[1]}`);
	}
	assert.deepEqual(bad, []);
});

// Docs audit 2026-12-26: nine docs told `node scripts/test-run.mjs --area <x>`, a file that is no command and knows no --area.
test("every script flag named in the docs is one the script knows, and every link leads to a file", () => {
	const bad = [];
	for (const f of docs()) {
		const text = readFileSync(f, "utf8"), name = relative(root, f);
		for (const [, cmd] of text.matchAll(/`([^`\n]+)`/g)) {
			const script = /^node (?:--\S+ )*((?:scripts|plugins)\/[\w./-]+\.(?:mjs|ts))\b/.exec(cmd)?.[1], file = script && [root, base].map(d => join(d, script)).find(existsSync);
			if (!file) continue; // a missing script is the test above
			const code = readFileSync(file, "utf8"), args = cmd.slice(cmd.indexOf(script) + script.length);
			for (const [, flag] of args.matchAll(/(?:^|[\s[])--([a-z][\w-]*)/g)) if (!new RegExp(`["'\`]--${flag}["'\`=]|\\b${flag}\\b\\s*:`).test(code)) bad.push(`${name}: ${script} --${flag}`);
		}
		for (const [, to] of text.matchAll(/\]\(([^)\s#]+)[^)]*\)/g)) if (!/^[a-z]+:/.test(to) && !existsSync(join(dirname(f), to))) bad.push(`${name}: link ${to}`);
	}
	assert.deepEqual(bad, []);
});

test("a change to the docs alone runs the tests that read them", () => {
	const tests = SMOKE.concat("tests/core/other.test.mjs");
	for (const t of SMOKE) assert.ok(existsSync(join(root, t)), `${t} is gone: fix SMOKE in scripts/test-select.mjs`);
	assert.deepEqual(affected(["README.md"], tests, { root, rev: new Map() }).files, SMOKE);
	assert.doesNotMatch(readFileSync(join(root, "scripts/test.mjs"), "utf8"), /smoke: \[\]/, "scripts/test.mjs leaves them out");
});
