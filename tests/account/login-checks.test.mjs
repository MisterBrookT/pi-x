// @area models @speed commit
// 2026-12-25: reading the account rows only reads. The hub job finishes pending sign-in checks (phi's page asks every 3 s during a
// Terminal sign-in) and keeps agy's saved login answer fresh.
import "./phi-host.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const T = mkdtempSync(join(tmpdir(), "phi-login-checks-")), agy = join(T, "agy");
process.env.PHI_HOME = T; process.env.PHI_AGY = agy;
writeFileSync(join(T, "config.json"), JSON.stringify({ accounts: [] }));
writeFileSync(agy, "#!/bin/sh\nexit 0\n"); chmodSync(agy, 0o700);
const { startLoginChecks } = await import("../../plugins/account/hub.ts");
const { agySaved, noteAgyLogin } = await import("../../plugins/account/accounts.ts");
const { accountRows } = await import("../../plugins/account/account-rows.ts");
const { kvSet } = await import("../../plugins/account/store.ts");
test.after(() => rmSync(T, { recursive: true, force: true }));
const until = async (what, f) => { const end = Date.now() + 10_000; while (!f()) { if (Date.now() > end) throw Error(`timed out: ${what}`); await new Promise(r => setTimeout(r, 20)); } };
const google = () => accountRows().find(r => r.id === "google-agy");

test("a login that ended is checked by the job, once, with nobody reading the rows", async t => {
	kvSet("account-check", { "google-agy": { signinAt: Date.now() } });
	let checks = 0, running = true;
	const deps = { tmux: async () => running ? { code: 0, out: "Open https://example.com" } : { code: 1, out: "" }, check: async () => { checks++; return { ok: true }; } };
	const stop = startLoginChecks({ deps, checkMs: 10, agyMs: 60_000 }); t.after(stop);
	await new Promise(r => setTimeout(r, 100));
	assert.equal(checks, 0, "the login still runs");
	running = false;
	await until("the check", () => google().check?.ok);
	await new Promise(r => setTimeout(r, 100));
	assert.equal(checks, 1);
});

test("the job saves agy's answer; the row shows what is saved", async t => {
	noteAgyLogin(false);
	assert.equal(google().state, "signedOut");
	const stop = startLoginChecks({ deps: { tmux: async () => ({ code: 1, out: "" }) }, checkMs: 60_000, agyMs: 60_000 }); t.after(stop);
	await until("agy's answer", () => agySaved() === true);
	assert.equal(google().state, "ok");
});
