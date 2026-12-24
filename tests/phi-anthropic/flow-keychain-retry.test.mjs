// @area models @speed commit @mac
// brook 2026-12-24 (via tools): "Retry one failed keychain read once after a short wait before treating the account as
// unusable for 30 minutes (claude-auth.ts)". The keychain here is a fake `security` first on PATH; it never reads the real one.
import "../account/phi-host.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const home = process.env.PHI_HOME = mkdtempSync(join(tmpdir(), "keychain-retry-"));
const { readClaudeToken } = await import("../../plugins/phi-anthropic/claude-auth.ts");
const { forgetLoginStates } = await import("../../plugins/account/accounts.ts");

const prof = join(home, "prof"), bin = join(home, "bin"), log = join(home, "reads"), count = () => readFileSync(log, "utf8").length;
mkdirSync(prof); mkdirSync(bin);
writeFileSync(join(prof, ".claude.json"), JSON.stringify({ oauthAccount: { accountUuid: "t" } }));
writeFileSync(join(home, "config.json"), JSON.stringify({ accounts: [{ id: "a", label: "A", configDir: prof }] }));
process.env.PATH = `${bin}:${process.env.PATH}`;
const login = JSON.stringify({ claudeAiOauth: { accessToken: "sk-ant-oat01-fake-fixture", expiresAt: Date.now() + 3600_000 } });
/** The first `fails` reads by the request path exit with `code`. accounts.ts reads once on its own first: that one always fails too. */
async function read(fails, code) {
	writeFileSync(join(bin, "security"), `#!/bin/sh\nprintf x >> '${log}'\n[ $(wc -c < '${log}') -le ${fails + 1} ] && exit ${code}\nprintf '%s' '${login}'\n`);
	chmodSync(join(bin, "security"), 0o700); writeFileSync(log, ""); forgetLoginStates();
	return readClaudeToken(prof);
}
const mac = { skip: process.platform !== "darwin" };

test("one failed keychain read is tried once more and the login is used", mac, async () => {
	assert.equal(await read(1, 36), "sk-ant-oat01-fake-fixture");
	assert.equal(count(), 3);
});

test("two failed reads end it: no third try", mac, async () => {
	await assert.rejects(read(9, 36), /credentials unavailable/);
	assert.equal(count(), 3);
});

test("no such keychain item (exit 44) is an answer, not a failed read: no second try", mac, async () => {
	await assert.rejects(read(9, 44), /credentials unavailable/);
	assert.equal(count(), 2);
});
