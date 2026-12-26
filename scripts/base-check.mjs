// New or changed test files must fail on the base's code: one that passes there does not show what the PR changes. pi-x's own
// copy of the rule in phi's scripts/test-run.mjs --base-check (tools 2026-12-26). `node scripts/test.mjs --base-check` runs it.
// Opt out: a line `// @passes-on-base <reason>` added in the same change; one from an older change exempts nothing.
// It cannot tell why a test fails there, so a file that needs something the base lacks counts as failing.
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { phiLinked } from "./needs-phi.mjs";
import { childEnv, runFiles } from "./test-run.mjs";

const FILE_MS = 30_000, TOTAL_MS = 90_000, INSTALL_MS = 180_000;
const PASSES = /^\s*\/\/\s*@passes-on-base\s+\S/, COMMENT = /^\s*(\/\/.*)?$/;
/** What tests load beside themselves: a new one goes to the base too, or every test that uses it would fail there. */
const SUPPORT = /^tests\/(.*\/)?(helpers|fixtures)\//;

/** -> {check, skip}: the added or modified files among `files`, and those of them whose change adds the opt-out line. A rename,
 *  and a change to `//` comments only, is no new test. */
export function testsToCheck(files, base, root) {
	const git = a => execFileSync("git", a, { cwd: root, encoding: "utf8", env: childEnv(), stdio: ["ignore", "pipe", "ignore"] }), list = a => git(a).split("\n").filter(Boolean);
	const status = new Map(list(["diff", "--name-status", "-M", base]).map(l => l.split("\t")).filter(p => /^[AM]$/.test(p[0])).map(([st, f]) => [f, st]));
	const untracked = new Set(list(["ls-files", "--others", "--exclude-standard"])), check = [], skip = [];
	for (const f of files) {
		if (!status.has(f) && !untracked.has(f)) continue;
		const diff = untracked.has(f) ? readFileSync(join(root, f), "utf8").split("\n").map(l => `+${l}`) : list(["diff", "-U0", base, "--", f]).filter(l => /^[+-]/.test(l) && !/^(\+\+\+|---) /.test(l));
		if (diff.some(l => l[0] === "+" && PASSES.test(l.slice(1)))) skip.push(f);
		else if (status.get(f) !== "M" || !diff.every(l => COMMENT.test(l.slice(1)))) check.push(f);
	}
	const support = [...status.keys(), ...untracked].filter(f => SUPPORT.test(f) && !f.endsWith(".test.mjs"));
	return { check, skip, support };
}

/** Runs `files` on the base's code (a worktree at `base`, with the new tests copied in) -> those that pass there. */
export async function passOnBase(files, base, root, { support = [], fileMs = FILE_MS, totalMs = TOTAL_MS } = {}) {
	if (!files.length) return [];
	const dir = mkdtempSync(join(realpathSync(tmpdir()), "base-check-")), env = childEnv(), opt = { cwd: root, env, stdio: "ignore" };
	const packages = process.env.PHI_PACKAGES, clean = () => { try { execFileSync("git", ["worktree", "remove", "--force", dir], opt); } catch { rmSync(dir, { recursive: true, force: true }); } };
	let deadline;
	try {
		execFileSync("git", ["worktree", "add", "-q", "--detach", dir, base], opt);
		const lock = at => { try { return readFileSync(join(at, "package-lock.json"), "utf8"); } catch { return ""; } };
		if (lock(dir) !== lock(root)) execFileSync("npm", ["ci", "--ignore-scripts", "--no-audit", "--no-fund"], { cwd: dir, env, stdio: ["ignore", "ignore", "inherit"], timeout: INSTALL_MS });
		else if (existsSync(join(root, "node_modules"))) symlinkSync(realpathSync(join(root, "node_modules")), join(dir, "node_modules"));
		if (phiLinked(root)) execFileSync(process.execPath, ["scripts/link-base.mjs", join(realpathSync(join(root, "plugins/core")), "../..")], { cwd: dir, env, stdio: "ignore" });
		for (const f of [...files, ...support]) { mkdirSync(dirname(join(dir, f)), { recursive: true }); cpSync(join(root, f), join(dir, f)); }
		process.env.PHI_PACKAGES = dir; // a Pi that a test starts loads the base's plugins, not this checkout's
		deadline = setTimeout(() => { console.error(`base check: stopped after ${totalMs / 1000} s; look for a test that hangs on the base`); clean(); process.exit(1); }, totalMs);
		const r = await runFiles(files, { cwd: dir, timeoutMs: fileMs, rerun: false, log: join(dir, ".timings.jsonl"), print: () => {} });
		for (const f of r.timedOut) console.log(`base check: ${f} still ran after ${fileMs / 1000} s on the base, killed (counts as failing there)`);
		return files.filter(f => !r.failed.includes(f));
	} finally {
		clearTimeout(deadline); clean();
		if (packages === undefined) delete process.env.PHI_PACKAGES; else process.env.PHI_PACKAGES = packages;
	}
}

/** The check for the test files `files` -> ok. */
export async function baseCheck(files, base, root) {
	const t0 = Date.now(), { check, skip, support } = testsToCheck(files, base, root), weak = await passOnBase(check, base, root, { support });
	if (skip.length) console.log(`base check: skipped (@passes-on-base in this change): ${skip.join(", ")}`);
	for (const f of weak) console.error(`PASSES ON BASE: ${f} (a new or changed test must fail on the base; else add // @passes-on-base <reason>)`);
	console.log(`base check: ${check.length} test files against ${base.slice(0, 7)} in ${((Date.now() - t0) / 1000).toFixed(1)} s${weak.length ? `; ${weak.length} pass there` : ""}`);
	return !weak.length;
}
