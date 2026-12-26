#!/usr/bin/env node
// pi-x's tests. Its own run without phi; those that need phi (scripts/needs-phi.mjs) run only where a phi checkout is linked
// (scripts/link-base.mjs). The runner pieces: runFiles (a process per file, hermetic preload, hang kill, one
// rerun alone), test-select (the files a diff can affect) and quarantine (tests/quarantine.json).
//   node scripts/test.mjs [--tier commit|pr|nightly] [--browser] [files...]   default: commit + pr, no browser
//   npm test (no args)        brook 2026-12-21 (<= 10 s): the tests that import or name a file this branch changed (vs the
//                             merge base with origin/main, uncommitted included), minus those that start a browser, hub, Pi
//                             or tmux or ran > 2 s (the base's scripts/test-fast.mjs); prints what it left to CI
//   --slow                    npm run test:slow: those left-out files, under the machine-wide heavy lock (scripts/heavy-lock.mjs)
//   --all                     the whole tier, unfiltered: CI and the nightly; refused on the Mac
//   --affected --base <sha>   CI: only the files the diff since <sha> can affect (the whole tier on a foundation change)
//   --base-check              of the selected files, the new or changed ones must fail on the base's code (base-check.mjs);
//                             CI runs it in each job, where the browser and phi those files need are there
//   --list-browser            print how many selected files need a browser (CI installs Playwright only then)
//   --list                    print the selected files, run nothing
//   --own | --phi             only the files that need no phi | only those that do (CI's two jobs)
//   --mac                     only the files that need macOS (@mac on their first line), with and without phi
//   --result <file>           write {files, failed, flaky} as JSON (scripts/nightly.mjs reads it)
//   --flaky-out <file>        CI: the gate's flaky files ({file, why} per line) for scripts/quarantine.mjs
//   --shard i/n               CI: part i of n (brook 2026-12-16, pr budget 3 min: the whole tier took 7-9 min in one job)
// brook 12-14 (hub testing.md rule 8): in CI a test file the PR changed must pass; any other failing file is rerun once
// alone and a pass = flaky (quarantined, not blocking); quarantined files run, reported, never blocking. Locally every
// failing file is rerun once. The nightly (--tier nightly) runs everything; its last job keeps the quarantine list current.
import { appendFileSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { runFiles, shardOf, FULL_RUN_REFUSED, TIMINGS } from "./test-run.mjs";
import { leftLine, localPick } from "./test-fast.mjs";
import { heavyLock } from "./heavy-lock.mjs";
import { affected } from "./test-select.mjs";
import { phiFilesOf, phiLinked } from "./needs-phi.mjs";
import { quarantinedFiles } from "./quarantine.mjs";
import { baseCheck } from "./base-check.mjs";
import { withoutPreload } from "./preload-check.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const bare = withoutPreload(root);
if (bare.length) { console.error(`[test] these start tests without the preload, so with the real home; add --import ./tests/helpers/hermetic.mjs:\n  ${bare.join("\n  ")}`); process.exit(2); }
const args = process.argv.slice(2), files = args.filter(a => a.endsWith(".mjs"));
const val = k => args.includes(k) ? args[args.indexOf(k) + 1] : undefined;
const tier = val("--tier") ?? "pr", slow = args.includes("--slow"), browser = args.includes("--browser") || slow, flakyOut = val("--flaky-out"), resultOut = val("--result");
const listing = args.includes("--list") || args.includes("--list-browser"), macOnly = args.includes("--mac");
const ci = !!process.env.CI, order = ["commit", "pr", "nightly"];
const git = a => execFileSync("git", a, { cwd: root, encoding: "utf8" }).split("\n").filter(Boolean);
// Local default: the branch's affected files. --all, a file list, --base or the nightly tier say otherwise.
const local = !ci && !files.length && !args.includes("--all") && !val("--base") && tier !== "nightly";
const fastOnly = local && !args.includes("--affected");
if (!ci && !files.length && !local && !val("--base") && !listing) { console.error(FULL_RUN_REFUSED); process.exit(2); }
const base = val("--base") ?? (local ? git(["merge-base", "origin/main", "HEAD"])[0] : undefined);
const head = f => readFileSync(join(root, f), "utf8").split("\n").slice(0, 5).join("\n");
const tagged = f => /@speed\s+(\w+)/.exec(head(f))?.[1] ?? "commit";
const isMac = f => /@mac\b/.test(head(f).split("\n")[0]);
const usesBrowser = f => /from "playwright"|import\("playwright"\)|helpers\/(ui-net|browser)\.mjs|chromium\./.test(readFileSync(join(root, f), "utf8"));
const all = readdirSync(join(root, "tests"), { recursive: true }).map(String).filter(f => /\.test\.mjs$/.test(f) && !/^(helpers|fixtures)\//.test(f)).map(f => join("tests", f)).sort();
const q = quarantinedFiles(root);
let pick = files.length ? files : all.filter(f => order.indexOf(tagged(f)) <= order.indexOf(tier) && (fastOnly || browser || !usesBrowser(f)) && (macOnly ? isMac(f) : process.platform === "darwin" || !isMac(f)));
// Local tier runs leave quarantined files out; the gate and the nightly keep them.
if (!files.length && !ci && tier !== "nightly") pick = pick.filter(f => !q.includes(f));
// A named file always runs. Without a phi checkout the files that need one are left to CI's phi job.
if (!files.length) {
	const needs = phiFilesOf(root), wantPhi = args.includes("--phi"), before = pick.length;
	if (wantPhi && !phiLinked(root)) { console.error("[test] --phi needs a phi checkout: npm run link-base -- <checkout>"); process.exit(2); }
	if (wantPhi) pick = pick.filter(f => needs(f).size);
	else if (args.includes("--own") || !phiLinked(root)) pick = pick.filter(f => !needs(f).size);
	if (!wantPhi && pick.length < before && !listing) console.log(`[test] ${before - pick.length} files need phi: left to the phi job`);
}
const changed = base ? [...new Set([...git(["diff", "--name-only", base]), ...(local ? git(["ls-files", "--others", "--exclude-standard"]) : [])])] : [];
if ((args.includes("--affected") || local) && base) {
	const a = affected(changed, pick, { root, ...(fastOnly ? { near: false, direct: true } : {}) });
	console.log(`[test] affected: ${a.files.length} of ${pick.length} files${a.all ? " (whole tier: a foundation changed)" : ""}`);
	pick = pick.filter(f => a.files.includes(f));
	// brook 2026-12-21 (via tools): "npm test on the Mac takes <= 10 s ... anything that starts a browser, a hub, a Pi or tmux
	// is CI-only; keep one explicit command for the slow affected ones."
	if (fastOnly) {
		const p = localPick(pick, { root, log: TIMINGS });
		pick = slow ? [...p.left.keys()] : p.fast;
		if (!slow && p.left.size) console.log(`[test] ${leftLine(p.left)}`);
	}
}
if (!ci && pick.length && !listing && (slow || browser || pick.some(usesBrowser))) await heavyLock(`${root} test:slow`);
if (val("--shard")) pick = shardOf(pick, val("--shard"));
// PHI_PACKAGES = this repo: the base plus these plugins are installed, nothing from the Mac's Pi settings.
process.env.PHI_PACKAGES ??= root;
if (args.includes("--list")) { console.log(pick.join("\n")); process.exit(0); }
if (args.includes("--list-browser")) { console.log(pick.filter(usesBrowser).length); process.exit(0); }
if (args.includes("--base-check")) {
	if (!base) { console.error("[test] --base-check needs --base <sha>"); process.exit(2); }
	const left = changed.filter(f => all.includes(f) && (order.indexOf(tagged(f)) > order.indexOf(tier) || (isMac(f) && process.platform !== "darwin")));
	if (left.length) console.log(`base check: not run here (nightly or macOS only): ${left.join(", ")}`);
	process.exit(await baseCheck(pick, base, root) ? 0 : 1);
}
console.log(`[test] ${pick.length} files (tier ${tier}${browser ? ", browser" : ""})`);
// Property tests (tests/helpers/props.mjs): the same cases in every PR, new ones every night, one seed for all shards of a run.
if (tier === "nightly") console.log(`[test] property tests: PHI_FC_SEED=${process.env.PHI_FC_SEED ??= String((Number(process.env.GITHUB_RUN_ID) || Date.now()) % 2 ** 31)}`);
const saveResult = r => { if (resultOut) writeFileSync(resultOut, JSON.stringify({ ...r, ...(tier === "nightly" ? { seed: Number(process.env.PHI_FC_SEED) } : {}) })); };
if (!pick.length) { saveResult({ files: 0, failed: [], flaky: [] }); process.exit(0); }
const own = new Set(changed.filter(p => /\.test\.mjs$/.test(p)));
const r = await runFiles(pick, { cwd: root, rerun: f => !own.has(f), nonBlocking: ci && tier !== "nightly" ? q.filter(f => !own.has(f)) : [] });
// The detached base has no linked Phi checkout. Only explicit quarantine can make a failure non-blocking.
if (flakyOut && r.flaky.length) appendFileSync(flakyOut, r.flaky.map(file => JSON.stringify({ file, why: r.why[file] }) + "\n").join(""));
saveResult({ files: pick.length, failed: r.failed, flaky: r.flaky });
console.log(`[test] ${r.failed.length ? "FAIL" : "ok"}: ${pick.length} files${r.failed.length ? `; failed: ${r.failed.join(", ")}` : ""}${r.flaky.length ? `; flaky (passed alone): ${r.flaky.join(", ")}` : ""}${r.reported?.length ? `; quarantined, failed (not blocking): ${r.reported.join(", ")}` : ""}`);
process.exit(r.failed.length ? 1 : 0);
