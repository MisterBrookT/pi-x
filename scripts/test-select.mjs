#!/usr/bin/env node
// brook 12-14 (hub skills/code/testing.md, the pr row): "a 10-line PR waited 2 h behind three flaky tests in a row". The pr
// gate runs only the test files a diff can affect: a changed test file itself, every test that imports a changed file
// (through any chain of imports, `#name` package imports too) or names its path in a string (a test reading a script or
// a page file as text), every test in the changed file's mirrored test folder (plugins/<p>/<dir>/x.ts -> tests/<p>/<dir>/),
// plus SMOKE, the repo-wide checks that any change can break. A change to a shared foundation (the hermetic preload, the runner,
// the lockfile) runs the whole tier. Root-relative paths; `root` is a parameter so phi-personal's runner uses the same code.
//   node scripts/test-select.mjs [--base <sha>]   print the affected files and why (default base: merge base with origin/main)
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";

const here = join(import.meta.dirname, "..");
const CODE = /\.(ts|mjs|js|cjs)$/;
export const TEST = /\.test\.(mjs|ts|js)$/;
const stem = p => p.replace(/\.(ts|mjs|js|cjs|json)$/, "");

/** Changing one of these can break any test: the whole tier runs. brook 2026-12-16 (pr budget 3 min): of the test helpers
 *  only the preloaded hermetic.mjs; any other helper reaches its tests through the import graph (phi-personal #60 changed
 *  one db helper and ran all 291 files, 7.4 min). */
export const FOUNDATIONS = /^(tests\/helpers\/hermetic\.mjs$|scripts\/(test-run|test-select|test-temp|tiers|test-usage)\.mjs$|package(-lock)?\.json$|\.github\/(workflows\/pr\.yml|actions\/)|tsconfig\.json$)/;

/** brook 12-14: the always-run smoke set. Repo-wide checks (they read every file, so any change can break them) and the
 *  one test that loads every plugin. tests/scripts/test-select.test.mjs keeps it complete: a test that walks the repo
 *  (git ls-files, allTests, a recursive readdir, eslint, knip, tsc, depcruise) must be listed here. */
export const SMOKE = [
	"tests/flow-code-quality.test.mjs", "tests/flow-dead-code.test.mjs", "tests/flow-depcruise.test.mjs", "tests/flow-docs-paths.test.mjs",
	"tests/flow-eslint.test.mjs", "tests/flow-eslint-typed.test.mjs", "tests/flow-knip.test.mjs", "tests/flow-no-private-names.test.mjs", "tests/flow-one-owner.test.mjs",
	"tests/flow-plugins-standalone.test.mjs", "tests/flow-readmes.test.mjs", "tests/flow-repo-clutter.test.mjs", "tests/flow-tests-layout.test.mjs",
	"tests/flow-types.test.mjs", "tests/core/flow-no-old-name.test.mjs", "tests/core/flow-no-tracked-scratch.test.mjs",
	"tests/core/flow-no-fixed-waits.test.mjs", "tests/core/flow-knobs-registry.test.mjs", "tests/scripts/flow-baselines-only-shrink.test.mjs",
	"tests/scripts/file-size.test.mjs", "tests/scripts/flow-launchd-no-proxy.test.mjs",
];
/** Repo-wide tests about test files only: the gate's --meta step runs them when a test file changed (test-run.mjs META). */
export const META_ONLY = ["tests/scripts/flow-test-tags.test.mjs", "tests/scripts/ratchet.test.mjs"];
/** Tests that name a repo-wide tool but run it only in a small temp repo of their own: a change reaches them through the
 *  import graph, so they stay out of SMOKE (12-25; together about 24 s on every PR). */
export const TEMP_REPO = ["tests/scripts/checks.test.mjs", "tests/scripts/flow-dev-loop.test.mjs"];
/** A test that walks the whole repo: it belongs in SMOKE. */
export const REPO_WIDE = /git", \["ls-files|allTests\(|readdirSync\([^)]*recursive|eslint\.js|knip|tsc\b|depcruise|dependency-cruiser/;

const SPEC = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*|new URL\(\s*)["'`]([^"'`\n]+)["'`]/g;
/** The repo files one source file imports (relative and `#name` specifiers, resolved; bare packages left out). */
export function importsOf(file, text, { root = here, imports = {} } = {}) {
	const out = new Set();
	for (const m of text.matchAll(SPEC)) {
		const s = m[1];
		let target;
		if (s.startsWith(".")) target = normalize(join(dirname(file), s));
		else if (s.startsWith("#")) { const v = imports[s]; target = typeof v === "string" ? v : v?.default; if (target) target = normalize(target); }
		if (!target || target.startsWith("..")) continue;
		for (const t of [target, ...[".ts", ".mjs", ".js"].map(e => target + e), join(target, "index.ts")]) if (existsSync(join(root, t))) { out.add(t.replace(/\/$/, "")); break; }
	}
	return out;
}

/** The tracked code files of the repo (no symlinks: a package's linked base is not its own). */
const tracked = root => execFileSync("git", ["ls-files", "-s"], { cwd: root, encoding: "utf8", maxBuffer: 64 << 20 }).split("\n")
	.filter(l => l && !l.startsWith("120000")).map(l => l.split("\t")[1]).filter(f => existsSync(join(root, f)));

/** file -> the files that import it (the reverse import graph over the repo's code). */
export function importers(root = here, files = tracked(root).filter(f => CODE.test(f))) {
	let imports = {}; try { imports = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).imports ?? {}; } catch {}
	// A test that names a path in a string (spawns plugins/remote/hub/hub-service.ts, reads a page file as text) depends on it
	// as much as an import does. Only tests and helpers: a source file's comments name paths it does not use.
	const stems = files.filter(f => !TEST.test(f) && /^(plugins|scripts|state)\//.test(f)).map(f => [stem(f), f]);
	const rev = new Map(), edge = (d, f) => { if (d !== f) (rev.get(d) ?? rev.set(d, new Set()).get(d)).add(f); };
	for (const f of files) {
		let t; try { t = readFileSync(join(root, f), "utf8"); } catch { continue; }
		for (const d of importsOf(f, t, { root, imports })) edge(d, f);
		if (TEST.test(f) || f.startsWith("tests/helpers/")) for (const [s, d] of stems) if (t.includes(s)) edge(d, f);
	}
	return rev;
}

/** The mirrored test folder of a source file: plugins/<p>/<dir>/x.ts -> tests/<p>/<dir>/, scripts/x.mjs -> none (a script
 *  is one module; its test is named after it), state/x.ts -> tests/state/. */
export const mirrorDir = p => /^plugins\//.test(p) ? `tests/${dirname(p.slice("plugins/".length))}/` : /^state\//.test(p) ? "tests/state/" : undefined;


/** Tests reached backwards through the import graph from a changed source file. */
function reached(p, rev, add, direct) {
	if (direct) { for (const i of rev.get(p) ?? []) if (TEST.test(i)) add(i, `imports ${p}`); return; }
	const seen = new Set([p]), queue = [p];
	while (queue.length) for (const i of rev.get(queue.shift()) ?? []) if (!seen.has(i)) { seen.add(i); queue.push(i); if (TEST.test(i)) add(i, `imports ${p}`); }
}
/** Tests that name a changed non-code path (a fixture, an asset, a plist) in their text. */
function naming(paths, tests, root, why, add) {
	if (!paths.length) return;
	for (const t of tests.filter(t => !why.has(t))) { let s = ""; try { s = readFileSync(join(root, t), "utf8"); } catch {} const hit = paths.find(n => s.includes(n)); if (hit) add(t, `names ${hit}`); }
}
const FOLDER = /new URL\(\s*["'`](\.[^"'`\n]*\/)["'`]\s*,\s*import\.meta\.url/g;
/** Tests that read a folder of the repo by URL (they list its files, so they name none): any file under it. Not the repo
 *  root: a test that walks the whole repo belongs in SMOKE. */
function readingFolder(src, tests, root, add) {
	for (const t of tests) {
		let s = ""; try { s = readFileSync(join(root, t), "utf8"); } catch {}
		for (const m of s.matchAll(FOLDER)) {
			const dir = normalize(join(dirname(t), m[1])), hit = /^\.{0,2}\/$/.test(dir) ? undefined : src.find(p => p.startsWith(dir));
			if (hit) add(t, `reads ${dir}`);
		}
	}
}
/** Tests in the mirrored folder of a changed file, not in subfolders. */
function nextTo(p, tests, add) {
	const d = mirrorDir(p);
	if (d) for (const t of tests) if (t.startsWith(d) && !t.slice(d.length).includes("/")) add(t, `next to ${p}`);
}

/** -> {all, files, why: Map(test -> reason)}. `tests` = the candidate test files (a tier); `changed` = paths changed vs the base. */
/** Local runs (brook 2026-12-21, "fast unit tests for the changed files only") pass `near: false` (no folder rule: 39 of
 *  68 files for one plugins/core file) and `direct: true` (only tests that import or name a changed file themselves, not
 *  through a chain); CI keeps both. */
export function affected(changed, tests, { root = here, smoke = SMOKE, rev, near = true, direct = false } = {}) {
	const found = changed.find(p => FOUNDATIONS.test(p));
	if (found) return { all: true, files: [...tests], why: new Map(tests.map(t => [t, `foundation ${found} changed`])) };
	const why = new Map(), add = (t, r) => { if (tests.includes(t) && !why.has(t)) why.set(t, r); };
	for (const t of smoke) add(t, "smoke");
	const own = changed.filter(p => TEST.test(p)), src = changed.filter(p => !TEST.test(p));
	for (const p of own) add(p, "changed");
	rev ??= importers(root);
	for (const p of src) reached(p, rev, add, direct);
	naming(src.filter(p => !CODE.test(p) && !/\.(md|json)$/.test(p)), tests, root, why, add);
	readingFolder(src, tests, root, add);
	if (near) for (const p of src) nextTo(p, tests, add);
	return { all: false, files: tests.filter(t => why.has(t)), why };
}

if (import.meta.main) {
	const { filesFor, mergeBase } = await import("./test-run.mjs");
	const i = process.argv.indexOf("--base"), base = i > 0 ? process.argv[i + 1] : mergeBase();
	const changed = execFileSync("git", ["diff", "--name-only", base], { cwd: here, encoding: "utf8" }).split("\n").filter(Boolean);
	const r = affected(changed, filesFor({ tier: "pr", ci: true }));
	for (const [t, w] of r.why) console.log(`${t}  (${w})`);
	console.log(`${r.files.length} files${r.all ? " (whole tier)" : ""}`);
}
