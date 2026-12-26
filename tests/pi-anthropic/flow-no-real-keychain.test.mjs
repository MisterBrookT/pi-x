// @area models @speed nightly @real (12-02: needs real pi, keychain, ffmpeg or live runtime; fails without them on the DGX runner)
// brook 2026-11-30: "Tests must never read real credentials." phi-anthropic tests failed on the Mac because the stream read the
// real keychain item 'Claude Code-credentials' (malformed) although the test passed a fake key. Rule: every other test in
// tests/pi-anthropic passes with a `security` that fails loudly and logs each call; a test needing a login
// uses fake-claude-login.mjs (its own PHI_HOME-scoped profile and stub).
import "../helpers/real-temp.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readdirSync, readFileSync, existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const dir = dirname(fileURLToPath(import.meta.url));
const files = readdirSync(dir).filter(f => /\.test\.(mjs|ts)$/.test(f) && f !== "flow-no-real-keychain.test.mjs")
	.filter(f => process.platform === "darwin" || !/^\/\/ @area .*@mac\b/.test(readFileSync(join(dir, f), "utf8"))); // a @mac file runs on a Mac only (nightly 2026-12-26, red on Linux)

test("no phi-anthropic test touches the real keychain", () => {
	// Named, so scripts/needs-phi.mjs sees that this file needs phi too: this one starts phi's hub.
	assert.ok(files.includes("flow-disabled-routing.test.mjs"));
	const jail = mkdtempSync(join(tmpdir(), "phi-nokeychain-")), bin = join(jail, "bin"), log = join(jail, "security.log");
	spawnSync("mkdir", ["-p", bin]);
	writeFileSync(join(bin, "security"), `#!/bin/sh\necho "$*" >> "${log}"\necho "REAL KEYCHAIN TOUCHED: security $*" >&2\nexit 1\n`);
	chmodSync(join(bin, "security"), 0o700);
	const env = { ...process.env, PATH: `${bin}:${process.env.PATH}` };
	delete env.CLAUDE_CONFIG_DIR; delete env.PHI_ANTHROPIC_API_KEY; delete env.PI_ANTHROPIC_API_KEY; delete env.NODE_TEST_CONTEXT;
	const r = spawnSync(process.execPath, ["--import", join(dir, "../helpers/hermetic.mjs"), "--test", "--test-concurrency=4", ...files.map(f => join(dir, f))], { env, encoding: "utf8", timeout: 300_000 });
	const touched = existsSync(log) ? readFileSync(log, "utf8") : "";
	assert.equal(touched, "", `real keychain read by a test:\n${touched}`);
	assert.equal(r.status, 0, `phi-anthropic tests fail without real credentials:\n${(r.stdout + r.stderr).split("\n").filter(l => /✖|REAL KEYCHAIN|credentials|^\W*FAIL |Error/.test(l)).join("\n")}`);
});
