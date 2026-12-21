// @area models @speed commit
// brook 2026-12-06: "config.json accounts carry an `email`. An account whose login email (loginEmail()) differs from its
// configured email is not usable, and the accounts table shows 'signed in as X, expected Y'. Tonight brook re-logged two
// profiles into me@ by mistake."
import "./phi-host.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const H = process.env.PHI_HOME = mkdtempSync(join(tmpdir(), "phi-email-"));
const profile = (name, email) => { const d = join(H, name); mkdirSync(d); writeFileSync(join(d, ".credentials.json"), "{}"); writeFileSync(join(d, ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: email } })); return d; };
const right = profile("right", "work@example.com"), wrong = profile("wrong", "me@work.example"), none = profile("none", "x@y.z");
writeFileSync(join(H, "config.json"), JSON.stringify({ accounts: [
	{ id: "right", label: "r", configDir: right, email: "Work@example.com" },
	{ id: "wrong", label: "w", configDir: wrong, email: "work2@example.com" },
	{ id: "none", label: "n", configDir: none },
] }));
const k = await import("../../plugins/account/accounts.ts");
const { accountTable } = await import("../../plugins/account/account-table.ts");
const { evidence } = await import("../../plugins/account/route-log.ts");

test("an account signed in as another email than config.json says is not usable; a match (any case) or no email is", () => {
	const by = Object.fromEntries(k.inventory().map(a => [a.id, a]));
	assert.equal(k.wrongLogin(by.right), undefined);
	assert.equal(k.wrongLogin(by.none), undefined, "no configured email: no check");
	assert.equal(k.wrongLogin(by.wrong), "me@work.example");
	assert.deepEqual(evidence().filter(a => a.usable).map(a => a.id), ["right", "none"], "routing skips it");
});

test("the accounts table says 'signed in as X, expected Y' and how to sign in again", async () => {
	const rows = k.inventory().map(a => ({ id: a.id, provider: "claude", configDir: a.configDir, usage: {}, email: k.loginEmail(a), ...(k.wrongLogin(a) !== undefined ? { state: "wrongLogin", expected: a.email } : { state: "ok" }) }));
	const text = accountTable(rows, Date.now(), "UTC");
	assert.match(text, /^wrong\s+claude\s+-\s+wrong login/m);
	assert.ok(text.includes("wrong: signed in as me@work.example, expected work2@example.com."), text);
	assert.ok(text.includes(`Sign in wrong: CLAUDE_CONFIG_DIR=${wrong} claude auth login`), text);
	assert.match(text, /^work@example\.com\s+claude\s+-\s+ok/m);
});
