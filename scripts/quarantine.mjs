#!/usr/bin/env node
// brook 12-14 (hub skills/code/testing.md rule 8, "one flaky test must not block everyone"): tests/quarantine.json
// ({files: [{file, at, pr?, why, green?}]}). A file goes in the moment it is flaky (failed, passed when rerun alone) in the
// PR gate or the nightly; in the gate it then still runs, reported and non-blocking. It leaves after GREEN_NIGHTS green
// nightlies in a row (the nightly removes it) or with the fix PR, which removes its entry (a PR that changes the file must
// pass it). Shared with phi-personal: every function takes the repo root.
//   node scripts/quarantine.mjs --pr <n> <flaky.jsonl ...>   CI (the last job of the gate): open an auto-merge PR adding
//                                                            the gate's flaky files, and start the gate on it
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const here = join(import.meta.dirname, "..");
export const GREEN_NIGHTS = 3;
export const WHY = "Test files that were flaky (failed, then passed alone) in the PR gate or the nightly (scripts/quarantine.mjs). They still run in the gate, non-blocking, and in the nightly; out after 3 green nightlies in a row or with the fix PR, which removes the entry.";
const path = root => join(root, "tests/quarantine.json");
/** -> {why, files: [...]} (an empty list when the file is missing). */
export function readQuarantine(root = here) {
	try { return JSON.parse(readFileSync(path(root), "utf8")); } catch { return { why: WHY, files: [] }; }
}
export const quarantinedFiles = (root = here) => readQuarantine(root).files.map(f => f.file);
const write = (root, q) => writeFileSync(path(root), JSON.stringify({ ...q, why: WHY }, null, 2) + "\n");

/** Add entries ({file, at, pr?, why}) not listed yet. -> the files added. */
export function addQuarantine(entries, root = here) {
	const q = readQuarantine(root), have = new Set(q.files.map(f => f.file)), added = [];
	for (const e of entries) if (!have.has(e.file) && existsSync(join(root, e.file))) { q.files.push(e); have.add(e.file); added.push(e.file); }
	if (added.length) write(root, q);
	return added;
}

/** After a nightly: a quarantined file with no failure tonight counts one more green night; a failure or flake resets it.
 *  At GREEN_NIGHTS it leaves the list; a file that is gone leaves too. -> {released, changed}. */
export function nightTally(bad, root = here) {
	const q = readQuarantine(root), released = [];
	let changed = false;
	q.files = q.files.filter(e => {
		if (!existsSync(join(root, e.file))) { released.push(e.file); changed = true; return false; }
		const green = bad.includes(e.file) ? 0 : (e.green ?? 0) + 1;
		if (green !== e.green) { e.green = green; changed = true; }
		if (green >= GREEN_NIGHTS) { released.push(e.file); return false; }
		return true;
	});
	if (changed) write(root, q);
	return { released, changed };
}

/** The flaky rows the gate wrote ({file, why} per line) -> entries for tests/quarantine.json. */
export function entriesFrom(lines, { pr, at = new Date().toISOString().slice(0, 10) } = {}) {
	const seen = new Map();
	for (const l of lines) { let r; try { r = JSON.parse(l); } catch { continue; } if (r?.file && !seen.has(r.file)) seen.set(r.file, { file: r.file, at, ...(pr ? { pr: Number(pr) } : {}), why: `flaky in the gate: ${r.why ?? "failed, then passed alone"}` }); }
	return [...seen.values()];
}

const runIn = root => (cmd, a) => execFileSync(cmd, a, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const filesOf = title => title.match(/tests\/\S+?\.test\.mjs/g) ?? [];
/** The open quarantine PRs (branch quarantine/...) -> [{number, url, headRefName, title, mergeable, mergeStateStatus, files}]. */
export function openQuarantinePrs(run) {
	const all = JSON.parse(run("gh", ["pr", "list", "--state", "open", "--limit", "100", "--json", "number,url,headRefName,title,mergeable,mergeStateStatus"]) || "[]");
	return all.filter(p => p.headRefName?.startsWith("quarantine/")).map(p => ({ ...p, files: filesOf(p.title) }));
}

// CI: a branch off the base with the entries, a PR, the gate started on it, then auto-merge. A PR opened with the job's
// token starts no pull_request run (GitHub records an empty failed one), so the dispatched gate also posts its result as a
// `test (locked)` commit status (pr.yml), which the ruleset reads. One open PR per file: a file that already has one is
// skipped. A refused auto-merge is logged with gh's error (the PR stays; the nightly closes stale ones).
export function openPr(entries, { root = here, workflow, run = runIn(root), log = m => console.error(m) }) {
	let have = new Set();
	try { have = new Set(openQuarantinePrs(run).flatMap(p => p.files)); } catch (e) { log(`quarantine: could not list open quarantine PRs (${firstLine(e)})`); }
	const skip = entries.filter(e => have.has(e.file));
	if (skip.length) log(`quarantine: already in an open quarantine PR: ${skip.map(e => e.file).join(", ")}`);
	entries = entries.filter(e => !have.has(e.file));
	if (!entries.length) return "";
	const branch = `quarantine/${entries.map(e => e.file.replace(/^tests\//, "").replace(/\.test\.mjs$/, "").replace(/[^\w-]+/g, "-")).join("+").slice(0, 80)}`;
	run("git", ["fetch", "-q", "origin", "main"]);
	run("git", ["checkout", "-q", "-B", branch, "origin/main"]);
	const added = addQuarantine(entries, root);
	if (!added.length) return "";
	const title = `tests: quarantine ${added.join(", ")} (flaky in the gate of #${entries[0].pr})`;
	return pushPr({ branch, title, body: `Opened by the gate (scripts/quarantine.mjs): ${entries.map(e => `${e.file}: ${e.why}`).join("; ")}. Fix the test, then remove its entry.` }, { workflow, run, log });
}

/** Commit the changed list on the current branch, push it, open the PR, start the gate on it and set auto-merge. -> its URL. */
function pushPr({ branch, title, body }, { workflow, run, log }) {
	run("git", ["-c", "user.name=github-actions[bot]", "-c", "user.email=41898282+github-actions[bot]@users.noreply.github.com", "-c", "core.hooksPath=/dev/null", "commit", "-q", "-m", title, "--", "tests/quarantine.json"]);
	run("git", ["push", "-q", "-f", "origin", `HEAD:refs/heads/${branch}`]);
	const url = run("gh", ["pr", "create", "--head", branch, "--base", "main", "--title", title, "--body", body]);
	run("gh", ["workflow", "run", workflow, "--ref", branch]);
	try { run("gh", ["pr", "merge", url, "--auto", "--squash"]); } catch (e) { log(`quarantine: could not set auto-merge on ${url}: ${firstLine(e)}`); }
	return url;
}

/** After the night (scripts/nightly.mjs), over all shards together: tonight's `flaky` files go in, and with `count` every listed
 *  file that did not fail gets its green night. One PR when the list changed; it replaces an earlier night's that is still open. */
export function openNightPr({ at, flaky, failed, count }, { root = here, workflow, run = runIn(root), log = m => console.error(m) }) {
	const branch = "quarantine/night", open = openQuarantinePrs(run), inPr = new Set(open.filter(p => p.headRefName !== branch).flatMap(p => p.files));
	run("git", ["fetch", "-q", "origin", "main"]);
	run("git", ["checkout", "-q", "-B", branch, "origin/main"]);
	const added = addQuarantine(flaky.filter(f => !inPr.has(f)).map(file => ({ file, at, why: "flaky in the nightly (failed, then passed alone)" })), root);
	const { released, changed } = count ? nightTally([...flaky, ...failed], root) : { released: [], changed: false };
	if (!added.length && !changed) return "";
	for (const p of open.filter(p => p.headRefName === branch)) run("gh", ["pr", "close", p.url, "--comment", `Replaced by the night of ${at}.`]);
	const body = `Opened by the nightly (scripts/nightly.mjs). Added: ${added.join(", ") || "none"}. Out after ${GREEN_NIGHTS} green nights: ${released.join(", ") || "none"}. The other entries: their count of green nights.`;
	return pushPr({ branch, title: `tests: quarantine after the night of ${at}${added.length ? `: ${added.join(", ")}` : ""}`, body }, { workflow, run, log });
}
const firstLine = e => String(e?.stderr || e?.message || e).trim().split("\n").filter(Boolean).slice(-1)[0] ?? "";

/** The nightly: close each open quarantine PR that is conflicted, or whose files are no longer flaky: every file either
 *  already listed in tests/quarantine.json (its green-night count takes over) or not failed/flaky tonight (`bad`).
 *  -> the closed PRs. */
export function closeQuarantinePrs(bad, { root = here, run = runIn(root), log = () => {} } = {}) {
	const listed = new Set(quarantinedFiles(root)), closed = [];
	for (const p of openQuarantinePrs(run)) {
		const conflicted = p.mergeable === "CONFLICTING" || p.mergeStateStatus === "DIRTY";
		const stale = p.files.length && p.files.every(f => listed.has(f) || !bad.includes(f));
		if (!conflicted && !stale) continue;
		const why = conflicted ? "conflicts with main" : "its files are no longer flaky (listed already, or green tonight)";
		try { run("gh", ["pr", "close", p.url, "--delete-branch", "--comment", `Closed by the nightly: ${why}. A new flaky hit opens a fresh one.`]); closed.push({ ...p, why }); }
		catch (e) { log(`quarantine: could not close ${p.url}: ${firstLine(e)}`); }
	}
	return closed;
}

if (import.meta.main) {
	const a = process.argv.slice(2), i = a.indexOf("--pr"), pr = i >= 0 ? a.splice(i, 2)[1] : undefined;
	const w = a.indexOf("--workflow"), workflow = w >= 0 ? a.splice(w, 2)[1] : "pr.yml";
	const lines = a.filter(existsSync).flatMap(f => readFileSync(f, "utf8").split("\n").filter(Boolean));
	const entries = entriesFrom(lines, { pr });
	if (!entries.length) { console.log("quarantine: no flaky file in this gate"); process.exit(0); }
	console.log(`quarantine: ${entries.map(e => e.file).join(", ")}`);
	try { console.log(openPr(entries, { root: process.cwd(), workflow }) || "quarantine: already listed"); }
	catch (e) { console.error(`quarantine: could not open the PR (${firstLine(e)}); the nightly lists it`); }
}
