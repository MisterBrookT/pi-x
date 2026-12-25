#!/usr/bin/env node
// Explicit Phi integration only. Neither npm install nor Pi discovery needs an app checkout.
// Pass the host release or a local checkout; CI checks out phi's newest main in .base.
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const fixture = join(root, ".base");
const base = resolve(process.argv[2] ?? process.env.PHI_BASE_DIR ?? fixture);
if (!existsSync(join(base, "plugins/core"))) throw new Error(`No Phi checkout at ${base}; pass a path to npm run link-base -- <checkout>`);

const isLink = p => { try { return lstatSync(p).isSymbolicLink(); } catch { return false; } };
const linked = [];
const link = (from, to) => { if (isLink(to)) rmSync(to); if (existsSync(to)) return; mkdirSync(dirname(to), { recursive: true }); symlinkSync(from, to); linked.push("/" + to.slice(root.length + 1)); };
// Link only shared configs, not an ancestor tree: a release can contain this very package.
if (base !== fixture) {
	for (const file of ["tsconfig.json", "knip.json", "eslint.config.mjs", "eslint.typed.config.mjs"]) {
		if (existsSync(join(base, file))) link(join(base, file), join(fixture, file));
	}
}
for (const n of readdirSync(join(base, "plugins"), { withFileTypes: true })) if (n.isDirectory()) link(join(base, "plugins", n.name), join(root, "plugins", n.name));
for (const d of ["state", "apps", "assets"]) if (existsSync(join(base, d))) link(join(base, d), join(root, d));
for (const f of readdirSync(join(base, "scripts"))) link(join(base, "scripts", f), join(root, "scripts", f));
// Entry by entry: this repo has fixtures of its own. An older checkout linked the whole folder.
if (isLink(join(root, "tests/fixtures"))) rmSync(join(root, "tests/fixtures"));
for (const f of readdirSync(join(base, "tests/fixtures"))) link(join(base, "tests/fixtures", f), join(root, "tests/fixtures", f));
for (const f of readdirSync(join(base, "tests/helpers"))) link(join(base, "tests/helpers", f), join(root, "tests/helpers", f));
// The links are not part of this repo: git ignores them (.git/info/exclude, local to each checkout).
// In a worktree .git is a file: ask git where info/exclude is (brook 12-10: links in a worktree got committed).
// A release dir (~/.phi/releases/<sha>) is no git checkout: nothing to exclude there (brook 12-10: 48 releases failed on it).
let ex = "";
try { ex = resolve(root, execFileSync("git", ["rev-parse", "--git-path", "info/exclude"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim()); } catch { /* not a git checkout */ }
if (ex && existsSync(dirname(ex))) { const have = existsSync(ex) ? readFileSync(ex, "utf8").split("\n") : []; const add = linked.filter(l => !have.includes(l)); if (add.length) appendFileSync(ex, add.join("\n") + "\n"); }
console.log(`[link-base] linked to ${base}`);
