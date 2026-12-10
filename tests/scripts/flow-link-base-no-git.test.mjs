// @area scripts @speed commit
// brook 12-10: the Mac release failed 48 times: link-base ran `git rev-parse` in ~/.phi/releases/<sha>, which is not a git
// checkout. Outside git it links the base and skips the exclude step.
import test from "node:test";
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";

test("link-base works in a folder that is not a git checkout", () => {
	const repo = new URL("../..", import.meta.url).pathname, dir = mkdtempSync(join(tmpdir(), "release-"));
	// brook 2026-12-11: "make it find the base from node_modules/the pinned dependency, not from git": the base this checkout
	// is linked to (.base, the nightly worktree, or ~/.phi/live), read from the plugins/core link, else the pinned dependency.
	const base = existsSync(join(repo, "plugins/core")) ? dirname(dirname(realpathSync(join(repo, "plugins/core")))) : join(repo, "node_modules/@brooktang/pi-x");
	mkdirSync(join(dir, "scripts")); mkdirSync(join(dir, "plugins")); mkdirSync(join(dir, "tests"));
	cpSync(join(repo, "scripts/link-base.mjs"), join(dir, "scripts/link-base.mjs"));
	const r = spawnSync(process.execPath, [join(dir, "scripts/link-base.mjs"), base], { cwd: dir, encoding: "utf8", env: { ...process.env, GIT_CEILING_DIRECTORIES: tmpdir() } });
	assert.equal(r.status, 0, r.stderr);
	assert.ok(existsSync(join(dir, "plugins/core/phidb.ts")), "the base is linked");
});
