// @area models @speed commit @mac
// @passes-on-base the macOS-only test only moved into its own @mac file (phi 2026-12-26); no behaviour changed
// A Keychain that never answers must not hang a request.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import "../account/phi-host.mjs";

const dir = mkdtempSync(join(tmpdir(), "keychain-stalled-"));
process.env.PHI_HOME = dir; process.env.CLAUDE_CONFIG_DIR = dir; process.env.PATH = `${dir}${delimiter}${process.env.PATH}`;
writeFileSync(join(dir, "config.json"), JSON.stringify({ accounts: [{ id: "own", label: "own" }] }));
writeFileSync(join(dir, "security"), "#!/bin/sh\nexec sleep 30\n", { mode: 0o700 });
const { readClaudeToken } = await import("../../plugins/phi-anthropic/claude-auth.ts");

test("security subprocess times out rather than hanging on a stalled Keychain", async () => {
	const start = Date.now();
	await assert.rejects(readClaudeToken(), /credentials unavailable/);
	const ms = Date.now() - start;
	assert.ok(ms > 2500, `the stub was asked; took ${ms} ms`);
	assert.ok(ms < 15000, "every security call ends by its own timeout (3 s in accounts.ts, then 5 s and one 3 s retry)");
});
