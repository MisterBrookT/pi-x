#!/usr/bin/env node
// brook 2026-12-10 (repo split): phi-personal runs on the phi base. The base's shared folders (plugins/core, remote, ...,
// state, tests/helpers, tests/fixtures) are linked in, so the personal plugins' `../core/x.ts` imports resolve to the base.
// The base's installed.ts skips symlinked plugin folders, so a linked base plugin is never loaded twice.
//   node scripts/link-base.mjs [baseDir]   baseDir: PHI_BASE_DIR, else .base = a copy of the pinned dependency.
// The live Mac links to ~/.phi/live (the base release running there); CI and tests link to the pinned dependency. The pin
// is copied out of node_modules because Node strips TypeScript types only outside node_modules; .base resolves its own
// packages from its own node_modules (nested by npm) or this repo's.
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const pinned = join(root, "node_modules/@brooktang/pi-x"), copy = join(root, ".base");
const given = process.argv[2] ?? process.env.PHI_BASE_DIR;
if (!given && existsSync(pinned)) {
	rmSync(copy, { recursive: true, force: true });
	execFileSync("cp", [process.platform === "darwin" ? "-cR" : "-R", pinned, copy]);
}
const base = resolve(given ?? copy);
if (!existsSync(join(base, "plugins/core"))) { console.error(`[link-base] no phi base at ${base}`); process.exit(1); }

const isLink = p => { try { return lstatSync(p).isSymbolicLink(); } catch { return false; } };
const linked = [];
const link = (from, to) => { if (isLink(to)) rmSync(to); if (existsSync(to)) return; mkdirSync(dirname(to), { recursive: true }); symlinkSync(from, to); linked.push("/" + to.slice(root.length + 1)); };
for (const n of readdirSync(join(base, "plugins"), { withFileTypes: true })) if (n.isDirectory()) link(join(base, "plugins", n.name), join(root, "plugins", n.name));
for (const d of ["state", "apps", "assets"]) if (existsSync(join(base, d))) link(join(base, d), join(root, d));
for (const f of readdirSync(join(base, "scripts"))) link(join(base, "scripts", f), join(root, "scripts", f));
link(join(base, "tests/fixtures"), join(root, "tests/fixtures"));
for (const f of readdirSync(join(base, "tests/helpers"))) link(join(base, "tests/helpers", f), join(root, "tests/helpers", f));
// The links are not part of this repo: git ignores them (.git/info/exclude, local to each checkout).
// In a worktree .git is a file: ask git where info/exclude is (brook 12-10: links in a worktree got committed).
// A release dir (~/.phi/releases/<sha>) is no git checkout: nothing to exclude there (brook 12-10: 48 releases failed on it).
let ex = "";
try { ex = resolve(root, execFileSync("git", ["rev-parse", "--git-path", "info/exclude"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim()); } catch { /* not a git checkout */ }
if (ex && existsSync(dirname(ex))) { const have = existsSync(ex) ? readFileSync(ex, "utf8").split("\n") : []; const add = linked.filter(l => !have.includes(l)); if (add.length) appendFileSync(ex, add.join("\n") + "\n"); }
console.log(`[link-base] linked to ${base}`);
