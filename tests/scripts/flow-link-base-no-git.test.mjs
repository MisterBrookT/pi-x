// @area scripts @speed commit
// brook 12-10: the Mac release failed 48 times: link-base ran `git rev-parse` in ~/.phi/releases/<sha>, which is not a git
// checkout. Outside git it links the base and skips the exclude step.
import test from "node:test";
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

test("link-base works in a folder that is not a git checkout", () => {
	const repo = new URL("../..", import.meta.url).pathname, dir = mkdtempSync(join(tmpdir(), "release-"));
	mkdirSync(join(dir, "scripts")); mkdirSync(join(dir, "plugins")); mkdirSync(join(dir, "tests"));
	cpSync(join(repo, "scripts/link-base.mjs"), join(dir, "scripts/link-base.mjs"));
	const r = spawnSync(process.execPath, [join(dir, "scripts/link-base.mjs"), join(repo, ".base")], { cwd: dir, encoding: "utf8", env: { ...process.env, GIT_CEILING_DIRECTORIES: tmpdir() } });
	assert.equal(r.status, 0, r.stderr);
	assert.ok(existsSync(join(dir, "plugins/core/phidb.ts")), "the base is linked");
});
