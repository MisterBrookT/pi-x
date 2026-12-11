#!/usr/bin/env node
// brook 2026-12-10 (repo split): phi-personal's tests against the pinned base (linked by scripts/link-base.mjs). The base's
// runner (test-run.mjs: per-file processes, hermetic preload, tier tags) is reused as-is, pointed at this repo's tests:
//   node scripts/test.mjs [--tier commit|pr|nightly] [files...]   default: commit + pr, no browser unless --browser
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2), files = args.filter(a => a.endsWith(".mjs"));
const tier = args.includes("--tier") ? args[args.indexOf("--tier") + 1] : "pr", browser = args.includes("--browser");
const order = ["commit", "pr", "nightly"];
const tagged = f => { const h = readFileSync(join(root, f), "utf8").split("\n").slice(0, 5).join("\n"); return /@speed\s+(\w+)/.exec(h)?.[1] ?? "commit"; };
const usesBrowser = f => /from "playwright"|import\("playwright"\)|helpers\/(ui-net|browser)\.mjs|chromium\./.test(readFileSync(join(root, f), "utf8"));
const all = readdirSync(join(root, "tests"), { recursive: true }).map(String).filter(f => /\.test\.mjs$/.test(f) && !/^(helpers|fixtures)\//.test(f)).map(f => join("tests", f)).sort();
const pick = files.length ? files : all.filter(f => order.indexOf(tagged(f)) <= order.indexOf(tier) && (browser || !usesBrowser(f)) && !(process.platform !== "darwin" && /@mac\b/.test(readFileSync(join(root, f), "utf8").split("\n")[0])));
const hermetic = join(root, "tests/helpers/hermetic.mjs");
// PHI_PACKAGES = this repo: the base plus these plugins are installed, nothing from the Mac's Pi settings.
const env = { ...process.env, PHI_PACKAGES: process.env.PHI_PACKAGES ?? root };
console.log(`[test] ${pick.length} files (tier ${tier}${browser ? ", browser" : ""})`);
const r = spawnSync(process.execPath, ["--import", hermetic, "--test", "--test-concurrency=4", "--test-timeout=120000", process.env.CI ? "--test-reporter=spec" : "--test-reporter=dot", ...pick], { cwd: root, env, stdio: "inherit" });
process.exit(r.status ?? 1);
