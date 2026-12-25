#!/usr/bin/env node
// pi-x's own night run, without phi (separate.md, 2026-12-25). launchd (scripts/dev.brook.pix-nightly.plist) starts it: a fresh
// clone of main, npm ci, the whole suite that needs no phi, and the result in phi.db kv `pix-nightly`.
// phi's nightly still runs this suite too, and /health reads only that one: this row is for comparing until phi's part goes.
// So it opens no issue, sends nothing and opens no quarantine PR.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { FULL_RUN_REFUSED, fullRunAllowed } from "./test-run.mjs";

const REPO = "https://github.com/MisterBrookT/pi-x.git", ROW = "pix-nightly";
const RUN_MS = 3_600_000, ALONE_MS = 360_000;
// Two full suites at once overload the Mac. Half an hour of waiting still ends this run by 07:00, when merges start again.
const WAIT_MS = 1_800_000, WAIT_STEP_MS = 30_000;
const list = (out, re) => re.exec(out)?.[1].split(", ").map(f => f.trim()).filter(Boolean) ?? [];
/** scripts/test.mjs's last line -> {files, failed, flaky}, or undefined when the run did not get that far. */
export function readResult(out) {
	const line = out.split("\n").findLast(l => /^\[test\] (FAIL|ok): \d+ files/.test(l));
	return line && { files: Number(/: (\d+) files/.exec(line)[1]), failed: list(line, /; failed: ([^;]+)/), flaky: list(line, /flaky \(passed alone\): ([^;]+)/) };
}

/** Waits until phi's night run has ended; throws when it has not by then. */
export async function afterPhi(d) {
	for (let waited = 0; d.phiRuns(); waited += WAIT_STEP_MS) {
		if (waited >= WAIT_MS) throw new Error(`phi's night run was still going after ${WAIT_MS / 60_000} min`);
		if (!waited) d.log("waiting for phi's night run to end");
		await d.sleep(WAIT_STEP_MS);
	}
}

/** One night. `d` = the outside world (real() below). -> the row it saved. A night that could not run is red and says why. */
export async function night(d) {
	const last = d.load(), row = { at: d.now(), ok: false };
	try {
		await afterPhi(d);
		row.sha = d.prepare();
		const quarantined = d.quarantined(), run = d.suite(), r = readResult(run.out);
		if (!r?.files) throw new Error(`the suite did not finish (exit ${run.code})`);
		// A quarantined file that passes once when rerun alone is known to be flaky: it does not make the night red.
		row.known = r.failed.filter(f => quarantined.includes(f) && !d.failsAlone(f));
		row.breaks = r.failed.filter(f => !row.known.includes(f));
		Object.assign(row, { files: r.files, flaky: r.flaky, ok: !row.breaks.length });
		if (!r.failed.length && run.code !== 0) throw new Error(`exit ${run.code} with no failed file`);
		if (row.breaks.length) row.text = `red: ${row.breaks.join(", ")}`;
	} catch (e) { row.ok = false; row.text = `did not run: ${String(e.message ?? e).split("\n")[0]}`; }
	finally { d.cleanup(); }
	const lastGreen = row.ok ? row.sha : last?.lastGreen;
	if (lastGreen) row.lastGreen = lastGreen;
	d.save(row); d.log(`${row.sha?.slice(0, 8) ?? "no commit"}: ${row.ok ? `green, ${row.files} files` : row.text}${row.known?.length ? `; known flaky: ${row.known.join(", ")}` : ""}`);
	return row;
}

async function real() {
	const { kvGet, kvSet } = await import("../plugins/shared/phidb.ts"), { quarantinedFiles } = await import("./quarantine.mjs");
	const dir = mkdtempSync(join(tmpdir(), "pix-night-"));
	const test = (args, o) => spawnSync(process.execPath, ["scripts/test.mjs", "--browser", ...args], { cwd: dir, encoding: "utf8", maxBuffer: 256 << 20, ...o });
	return {
		now: () => new Date().toISOString(), load: () => kvGet(ROW, undefined), save: row => { kvSet(ROW, row); }, log: m => console.log(`[pix-nightly ${new Date().toISOString()}] ${m}`),
		// No such job (phi is not installed): launchctl fails and says nothing on stdout.
		phiRuns: () => /^\tstate = running$/m.test(spawnSync("launchctl", ["print", `gui/${process.getuid()}/dev.brook.phi-nightly`], { encoding: "utf8", timeout: 10_000 }).stdout ?? ""),
		sleep: ms => new Promise(done => setTimeout(done, ms)),
		prepare: () => {
			execFileSync("git", ["clone", "-q", "--depth", "1", process.env.PIX_REPO || REPO, dir], { stdio: "inherit", timeout: 300_000 });
			execFileSync("npm", ["ci", "--prefer-offline", "--no-audit", "--no-fund"], { cwd: dir, stdio: ["ignore", "ignore", "inherit"], timeout: 900_000 });
			return execFileSync("git", ["-C", dir, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
		},
		quarantined: () => quarantinedFiles(dir),
		suite: () => { const r = test(["--own", "--tier", "nightly"], { stdio: ["ignore", "pipe", "inherit"], timeout: RUN_MS }); process.stdout.write(r.stdout ?? ""); return { code: r.status ?? r.signal, out: r.stdout ?? "" }; },
		failsAlone: file => [1, 2].every(() => test([file], { stdio: "ignore", timeout: ALONE_MS }).status !== 0),
		cleanup: () => rmSync(dir, { recursive: true, force: true, maxRetries: 3 }),
	};
}
// Real paths: launchd starts it through a link.
if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
	if (!fullRunAllowed()) { console.error(FULL_RUN_REFUSED); process.exit(2); }
	process.exit((await night(await real())).ok ? 0 : 1);
}
