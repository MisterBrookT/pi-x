#!/usr/bin/env node
// The last job of .github/workflows/nightly.yml: every shard's result (scripts/test.mjs --result) and the checks -> one nightly.json:
//   {sha, at, ok, files, breaks: [file], flaky: [file], known: [{file, at}], problem, seed}   the same shape as phi's (phi #306)
// `breaks` failed, and again alone. `flaky` failed, then passed alone. `known` failed but is in tests/quarantine.json: not red.
// `seed`: PHI_FC_SEED of the property tests, to run a red one again. `files`: how many test files ran. `problem`: a red that names no file, else "". Then, on main, the quarantine list is brought up to date by a pull request.
//   node scripts/nightly.mjs <results dir> <out file> <shard name ...>   env NEEDS = the workflow's `needs` as JSON
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openNightPr, readQuarantine } from "./quarantine.mjs";

/** -> {name: its result, or undefined when there is none that can be read}. */
export function readShards(dir, names) {
	const read = name => { try { return JSON.parse(readFileSync(join(dir, `result-${name}`, "result.json"), "utf8")); } catch { return undefined; } };
	return Object.fromEntries(names.map(name => [name, read(name)]));
}

/** `shards`: readShards. `needs`: job -> {result, outputs}; each output is one check's outcome. `quarantined`: [{file, at}]. */
export function mergeNight({ sha, at, shards, needs, quarantined }) {
	const since = new Map(quarantined.map(q => [q.file, q.at])), results = Object.values(shards).filter(Boolean);
	const failed = results.flatMap(r => r.failed), flaky = results.flatMap(r => r.flaky), problems = [];
	for (const [name, r] of Object.entries(shards)) if (!r?.files) problems.push(r ? `${name} ran 0 files` : `${name} ended without a result`);
	const missing = problems.length > 0, seed = results.find(r => r.seed !== undefined)?.seed;
	for (const [job, { result, outputs = {} }] of Object.entries(needs)) {
		const bad = Object.keys(outputs).filter(k => outputs[k] === "failure");
		if (bad.length) problems.push(`${job} failed: ${bad.join(", ")}`);
		else if (result !== "success" && !(job === "shard" && missing)) problems.push(`job ${job} ended: ${result}`);
	}
	const breaks = failed.filter(f => !since.has(f)), known = [...failed, ...flaky].filter(f => since.has(f)).map(file => ({ file, at: since.get(file) }));
	return { sha, at, ok: !breaks.length && !problems.length, files: results.reduce((n, r) => n + r.files, 0), breaks, flaky: flaky.filter(f => !since.has(f)), known, problem: problems.join("; "), ...(seed === undefined ? {} : { seed }) };
}

if (import.meta.main) {
	const [dir, out, ...names] = process.argv.slice(2), env = process.env;
	if (!names.length || !env.NEEDS) { console.error("nightly: this is the last job of .github/workflows/nightly.yml; start that workflow instead"); process.exit(2); }
	const night = mergeNight({ sha: env.GITHUB_SHA, at: new Date().toISOString(), shards: readShards(dir, names), needs: JSON.parse(env.NEEDS), quarantined: readQuarantine().files });
	writeFileSync(out, JSON.stringify(night, null, 2) + "\n");
	console.log(JSON.stringify(night, null, 2));
	// A run started by hand is no night, and in an incomplete one a file may not have run: neither counts as green.
	if (env.GITHUB_REF === "refs/heads/main") try {
		const url = openNightPr({ at: night.at.slice(0, 10), flaky: night.flaky, failed: [...night.breaks, ...night.known.map(k => k.file)], count: env.GITHUB_EVENT_NAME === "schedule" && !night.problem }, { workflow: "test.yml" });
		console.log(url || "quarantine: no change");
	} catch (e) { console.error(`quarantine: could not open the PR: ${String(e.stderr || e.message).trim()}`); }
	process.exit(night.ok ? 0 : 1);
}
