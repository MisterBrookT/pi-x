#!/usr/bin/env node
// Tests against another Pi than the one package.json pins (tools 2026-12-26): phi's Pi update must show whether pi-x works on
// the new Pi before it goes live. npm run use-pi -- <version> puts that Pi into node_modules, where every test finds it;
// package.json and the lockfile stay.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), ".."), want = process.argv[2] ?? "";
if (!/^\d+\.\d+\.\d+(-[\w.]+)?$/.test(want)) { console.error("use-pi: name an exact version: npm run use-pi -- 1.12.0"); process.exit(2); }
const names = Object.keys(JSON.parse(readFileSync(resolve(root, "package.json"), "utf8")).devDependencies).filter(n => n.startsWith("@earendil-works/"));
execFileSync("npm", ["install", "--no-save", "--ignore-scripts", "--no-audit", "--no-fund", ...names.map(n => `${n}@${want}`)], { cwd: root, stdio: "inherit" });
const wrong = names.filter(n => JSON.parse(readFileSync(resolve(root, "node_modules", n, "package.json"), "utf8")).version !== want);
if (wrong.length) { console.error(`use-pi: not at ${want}: ${wrong.join(", ")}`); process.exit(1); }
console.log(`use-pi: tests now run on Pi ${want}; npm ci goes back to the pinned one`);
