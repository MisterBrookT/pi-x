#!/usr/bin/env node
// brook 2026-12-10 (repo split): phi-personal's tests against the pinned base (linked by scripts/link-base.mjs). The base's
// runner pieces are reused as-is, pointed at this repo: runFiles (a process per file, hermetic preload, hang kill, one
// rerun alone), test-select (the files a diff can affect) and quarantine (tests/quarantine.json).
//   node scripts/test.mjs [--tier commit|pr|nightly] [--browser] [files...]   default: commit + pr, no browser
//   npm test (no args)        brook 2026-12-21 (<= 10 s): the tests that import or name a file this branch changed (vs the
//                             merge base with origin/main, uncommitted included), minus those that start a browser, hub, Pi
//                             or tmux or ran > 2 s (the base's scripts/test-fast.mjs); prints what it left to CI
//   --slow                    npm run test:slow: those left-out files, under the machine-wide heavy lock (scripts/heavy-lock.mjs)
//   --all                     the whole tier, unfiltered: CI and the nightly; refused on the Mac outside the nightly job
//   --affected --base <sha>   CI: only the files the diff since <sha> can affect (the whole tier on a foundation change)
//   --list-browser            print how many selected files need a browser (CI installs Playwright only then)
//   --flaky-out <file>        CI: the gate's flaky files ({file, why} per line) for scripts/quarantine.mjs
//   --shard i/n               CI: part i of n (brook 2026-12-16, pr budget 3 min: the whole tier took 7-9 min in one job)
// brook 12-14 (hub testing.md rule 8): in CI a test file the PR changed must pass; any other failing file is rerun once
// alone and a pass = flaky (quarantined, not blocking); quarantined files run, reported, never blocking. Locally every
// failing file is rerun once. The nightly (--tier nightly) runs everything and keeps the quarantine list current.
import { appendFileSync, readdirSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { runFiles, failsOnBase, shardOf, fullRunAllowed, FULL_RUN_REFUSED, TIMINGS } from "./test-run.mjs";
import { leftLine, localPick } from "./test-fast.mjs";
import { heavyLock } from "./heavy-lock.mjs";
import { affected, importers } from "./test-select.mjs";
import { selectInput } from "./pin-diff.mjs";
import { addQuarantine, nightTally, quarantinedFiles } from "./quarantine.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2), files = args.filter(a => a.endsWith(".mjs"));
const val = k => args.includes(k) ? args[args.indexOf(k) + 1] : undefined;
const tier = val("--tier") ?? "pr", slow = args.includes("--slow"), browser = args.includes("--browser") || slow, flakyOut = val("--flaky-out");
const ci = !!process.env.CI, order = ["commit", "pr", "nightly"];
const git = a => execFileSync("git", a, { cwd: root, encoding: "utf8" }).split("\n").filter(Boolean);
// Local default: the branch's affected files. --all, a file list, --base or the nightly tier say otherwise.
const local = !ci && !files.length && !args.includes("--all") && !val("--base") && tier !== "nightly";
const fastOnly = local && !args.includes("--affected");
if (!ci && !files.length && !local && !val("--base") && !args.includes("--list-browser") && !fullRunAllowed()) { console.error(FULL_RUN_REFUSED); process.exit(2); }
const base = val("--base") ?? (local ? git(["merge-base", "origin/main", "HEAD"])[0] : undefined);
const head = f => readFileSync(join(root, f), "utf8").split("\n").slice(0, 5).join("\n");
const tagged = f => /@speed\s+(\w+)/.exec(head(f))?.[1] ?? "commit";
const usesBrowser = f => /from "playwright"|import\("playwright"\)|helpers\/(ui-net|browser)\.mjs|chromium\./.test(readFileSync(join(root, f), "utf8"));
const all = readdirSync(join(root, "tests"), { recursive: true }).map(String).filter(f => /\.test\.mjs$/.test(f) && !/^(helpers|fixtures)\//.test(f)).map(f => join("tests", f)).sort();
const q = quarantinedFiles(root);
let pick = files.length ? files : all.filter(f => order.indexOf(tagged(f)) <= order.indexOf(tier) && (fastOnly || browser || !usesBrowser(f)) && !(process.platform !== "darwin" && /@mac\b/.test(head(f).split("\n")[0])));
// Local tier runs leave quarantined files out; the gate and the nightly keep them.
if (!files.length && !ci && tier !== "nightly") pick = pick.filter(f => !q.includes(f));
const changed = base ? [...new Set([...git(["diff", "--name-only", base]), ...(local ? git(["ls-files", "--others", "--exclude-standard"]) : [])])] : [];
if ((args.includes("--affected") || local) && base) {
	// brook 2026-12-16: a pin-only bump selects by the phi files that moved (scripts/pin-diff.mjs), not the whole tier.
	const s = selectInput(root, base, changed, pick);
	if (s.bump) console.log(`[test] pin bump ${s.bump.from.slice(0, 8)}..${s.bump.to.slice(0, 8)}: selecting by the phi files that moved`);
	const a = affected(s.changed, pick, { root, smoke: [], rev: s.files && importers(root, s.files), ...(fastOnly ? { near: false, direct: true } : {}) });
	console.log(`[test] affected: ${a.files.length + s.extra.filter(f => !a.files.includes(f)).length} of ${pick.length} files${a.all ? " (whole tier: a foundation changed)" : ""}`);
	pick = pick.filter(f => a.files.includes(f) || s.extra.includes(f));
	// brook 2026-12-21 (via tools): "npm test on the Mac takes <= 10 s ... anything that starts a browser, a hub, a Pi or tmux
	// is CI-only; keep one explicit command for the slow affected ones."
	if (fastOnly) {
		const p = localPick(pick, { root, log: TIMINGS });
		pick = slow ? [...p.left.keys()] : p.fast;
		if (!slow && p.left.size) console.log(`[test] ${leftLine(p.left)}`);
	}
}
if (!ci && pick.length && !args.includes("--list-browser") && (slow || browser || pick.some(usesBrowser))) await heavyLock(`${root} test:slow`);
if (val("--shard")) pick = shardOf(pick, val("--shard"));
// PHI_PACKAGES = this repo: the base plus these plugins are installed, nothing from the Mac's Pi settings.
process.env.PHI_PACKAGES ??= root;
if (args.includes("--list-browser")) { console.log(pick.filter(usesBrowser).length); process.exit(0); }
console.log(`[test] ${pick.length} files (tier ${tier}${browser ? ", browser" : ""})`);
if (!pick.length) process.exit(0);
const own = new Set(changed.filter(p => /\.test\.mjs$/.test(p)));
const r = await runFiles(pick, { cwd: root, rerun: f => !own.has(f), nonBlocking: ci && tier !== "nightly" ? q.filter(f => !own.has(f)) : [] });
// A file red twice that is red on the base too is main's break, not this PR's (named, not blocking).
if (ci && base && r.failed.length) {
	const other = r.failed.filter(f => !own.has(f)), green = other.length ? await failsOnBase(other, base, root) : [];
	const mains = other.filter(f => !green.includes(f));
	if (mains.length) { console.log(`[test] red on the base too (main's break, not this PR's; not blocking): ${mains.join(", ")}`); r.failed = r.failed.filter(f => !mains.includes(f)); }
}
if (flakyOut && r.flaky.length) appendFileSync(flakyOut, r.flaky.map(file => JSON.stringify({ file, why: r.why[file] }) + "\n").join(""));
// The nightly: a file flaky tonight is quarantined; 3 green nights in a row release one (the base nightly opens the PR).
if (tier === "nightly" && !files.length) {
	const at = new Date().toISOString().slice(0, 10), added = addQuarantine(r.flaky.map(file => ({ file, at, why: "flaky in the nightly (failed, then passed alone)" })), root);
	const { released } = nightTally([...r.flaky, ...r.failed].filter(f => !added.includes(f)), root);
	if (added.length || released.length) console.log(`[test] quarantine: +${added.join(", ") || "none"} -${released.join(", ") || "none"}`);
}
console.log(`[test] ${r.failed.length ? "FAIL" : "ok"}: ${pick.length} files${r.failed.length ? `; failed: ${r.failed.join(", ")}` : ""}${r.flaky.length ? `; flaky (passed alone): ${r.flaky.join(", ")}` : ""}${r.reported?.length ? `; quarantined, failed (not blocking): ${r.reported.join(", ")}` : ""}`);
process.exit(r.failed.length ? 1 : 0);
