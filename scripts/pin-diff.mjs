#!/usr/bin/env node
// Moving only phi.base is not a foundation change. The gate selects tests by the phi files changed between
// the old and the new pin, as if those files had changed here: they reach this repo's tests through the linked base
// (plugins/core, scripts/*, tests/helpers/*, ...) and the import graph; a phi foundation (the hermetic preload, the runner,
// phi's package files) still runs the whole tier. The nightly bump already ran the full suite on the new pin.
// The phi diff comes from a blobless clone of the pinned repo (trees only, about 1 s; no token, no API file cap).
//   node scripts/pin-diff.mjs --lock-key   the lockfile's hash without the pin lines (CI cache keys)
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// --lock-key runs before npm ci, when the base's scripts (test-select.mjs) are not linked in yet.
const lockOnly = import.meta.main && process.argv.includes("--lock-key");
const { FOUNDATIONS } = lockOnly ? { FOUNDATIONS: /$^/ } : await import("./test-select.mjs");
const PKG = "@brooktang/pi-x", FILES = ["package.json", "package-lock.json"];
const gitEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")));
const git = (args, cwd) => execFileSync("git", args, { cwd, encoding: "utf8", env: gitEnv(), stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 << 20 });

/** "git+https://host/x.git#<sha>" -> {url, sha}. */
export function pinOf(pkgText) {
	const pkg = JSON.parse(pkgText);
	const m = /^git\+(.+)#([0-9a-f]{7,40})$/.exec(pkg.phi?.base ?? pkg.dependencies?.[PKG] ?? "");
	return m ? { url: m[1], sha: m[2] } : undefined;
}

/** package.json or package-lock.json text with the pin's sha, resolved url, integrity and version blanked. */
export function stripPin(text) {
	const j = JSON.parse(text);
	if (j.phi?.base) j.phi.base = "pin";
	if (j.dependencies?.[PKG]) j.dependencies[PKG] = "pin";
	if (j.packages?.[""]?.dependencies?.[PKG]) j.packages[""].dependencies[PKG] = "pin";
	const e = j.packages?.[`node_modules/${PKG}`];
	if (e) for (const k of ["resolved", "integrity", "version"]) delete e[k];
	return JSON.stringify(j);
}

/** The lockfile's hash without the pin: npm and Playwright caches stay warm across pin bumps. */
export const lockKey = (root = ".") => createHash("sha256").update(stripPin(readFileSync(join(root, "package-lock.json"), "utf8"))).digest("hex").slice(0, 16);

/** {url, from, to} when the package files differ from `base` only in the pin, else undefined. */
export function pinBump(root, base) {
	const show = f => { try { return git(["show", `${base}:${f}`], root); } catch { return undefined; } };
	const old = FILES.map(show), now = FILES.map(f => readFileSync(join(root, f), "utf8"));
	if (old.some(t => t === undefined) || FILES.some((_, i) => stripPin(old[i]) !== stripPin(now[i]))) return undefined;
	const a = pinOf(old[0]), b = pinOf(now[0]);
	return a && b && a.url === b.url && a.sha !== b.sha ? { url: a.url, from: a.sha, to: b.sha } : undefined;
}

/** The phi paths changed from..to (a blobless clone of `url`; trees only). */
export function phiChanged({ url, from, to }, run = git) {
	const dir = mkdtempSync(join(tmpdir(), "phi-pin-"));
	try {
		run(["clone", "-q", "--bare", "--filter=blob:none", url, dir], tmpdir());
		// A pin can point at an older commit no longer reachable from the advertised refs; fetch both endpoints explicitly.
		// This clone lives for one diff. Detached maintenance can still be writing when cleanup removes it.
		run(["fetch", "-q", "--no-auto-maintenance", "origin", from, to], dir);
		return run(["diff", "--name-only", from, to], dir).split("\n").filter(Boolean);
	} finally { rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); }
}

const linkedHere = (root, p) => { const s = p.split("/"); for (let i = 1; i <= s.length; i++) { try { if (lstatSync(join(root, ...s.slice(0, i))).isSymbolicLink()) return true; } catch { return false; } } return false; };

/** Phi paths as this repo sees them: a linked path as itself; phi's package files as package.json (a foundation: the
 *  base's dependencies moved); a phi foundation as itself; anything else (configs read through node_modules/@brooktang/pi-x) in `named`. */
export function mapPhi(root, paths) {
	const changed = [], named = [];
	for (const p of paths) {
		if (FILES.includes(p)) changed.push("package.json");
		// phi's CI workflow is phi's own; its other foundations (the preload, the runner, tsconfig) are this repo's too.
		else if (FOUNDATIONS.test(p) && !p.startsWith(".github/")) changed.push(p);
		else if (linkedHere(root, p)) changed.push(p);
		else named.push(p);
	}
	return { changed: [...new Set(changed)], named };
}

/** The base's code files linked into this repo (graph nodes, so a chain inside the base reaches this repo's tests). */
export function linkedCode(root) {
	const out = [], walk = d => {
		for (const e of readdirSync(join(root, d), { withFileTypes: true })) {
			const p = `${d}/${e.name}`;
			if (e.name === "node_modules") continue;
			let dir = e.isDirectory(); if (e.isSymbolicLink()) { try { dir = statSync(join(root, p)).isDirectory(); } catch { dir = false; } }
			if (dir) walk(p); else if (/\.(ts|mjs|js|cjs)$/.test(e.name) && linkedHere(root, p)) out.push(p);
		}
	};
	for (const d of ["plugins", "state", "scripts", "tests/helpers"]) if (existsSync(join(root, d))) walk(d);
	return out;
}

/** Tests naming a phi path read through the installed package (`pi-x/<p>`, `.base/<p>`). */
export const namingTests = (root, tests, named) => tests.filter(t => { const s = readFileSync(join(root, t), "utf8"); return named.some(p => s.includes(`pi-x/${p}`) || s.includes(`.base/${p}`)); });

if (lockOnly) console.log(lockKey());

/** The gate's view of a diff since `base`: on a pin-only bump the package files are replaced by the phi paths that moved
 *  (`files` = graph nodes incl. the linked base, `extra` = tests naming a moved phi path). Otherwise the diff as is. */
export function selectInput(root, base, changed, tests, { diff = phiChanged } = {}) {
	const bump = changed.some(p => FILES.includes(p)) && pinBump(root, base);
	if (!bump) return { changed, extra: [] };
	const phi = mapPhi(root, diff(bump));
	const own = git(["ls-files", "-s"], root).split("\n").filter(l => l && !l.startsWith("120000")).map(l => l.split("\t")[1]).filter(f => /\.(ts|mjs|js|cjs)$/.test(f) && existsSync(join(root, f)));
	return { bump, changed: [...changed.filter(p => !FILES.includes(p)), ...phi.changed], extra: namingTests(root, tests, phi.named), files: [...own, ...linkedCode(root)] };
}
