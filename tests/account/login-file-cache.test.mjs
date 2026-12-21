// @area models @speed commit
// brook 12-19 (via tools/phi): "Pi startup 6.6 s, target < 1.5 s." ready()/wrongLogin() read and parsed each ~100 KB
// ~/.claude-*/.claude.json 32 times per start (96 reads). A login file is read once per version (mtime, size); a changed
// file is read again.
import "./phi-host.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs, { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

const H = process.env.PHI_HOME = mkdtempSync(join(tmpdir(), "phi-loginfile-"));
const reads = new Map(), orig = fs.readFileSync;
fs.readFileSync = function (p, ...a) { const s = String(p); if (/(\.claude|auth)\.json$/.test(s)) reads.set(s, (reads.get(s) ?? 0) + 1); return orig.call(this, p, ...a); };
syncBuiltinESMExports();
const claude = (name, email) => { const d = join(H, name); mkdirSync(d); writeFileSync(join(d, ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: email }, pad: "x".repeat(1000) })); return d; };
const a = claude("a", "a@x.io"), b = claude("b", "b@x.io");
const cx = join(H, "cx"); mkdirSync(cx);
const jwt = (o) => `h.${Buffer.from(JSON.stringify(o)).toString("base64url")}.s`;
writeFileSync(join(cx, "auth.json"), JSON.stringify({ tokens: { id_token: jwt({ email: "c@x.io", "https://api.openai.com/auth": { chatgpt_plan_type: "pro" } }) } }));
writeFileSync(join(H, "config.json"), JSON.stringify({ accounts: [
	{ id: "a", label: "a", configDir: a, email: "a@x.io" },
	{ id: "b", label: "b", configDir: b, email: "b@x.io" },
	{ id: "c", label: "c", provider: "codex", dir: cx, email: "c@x.io" },
] }));
const k = await import("../../plugins/account/accounts.ts");

test("each login file is read once across many calls, and again after it changes", () => {
	const by = Object.fromEntries(k.inventory().map(x => [x.id, x]));
	reads.clear();
	for (let i = 0; i < 32; i++) for (const x of Object.values(by)) { k.ready(x); k.wrongLogin(x); k.loginEmail(x); k.planOf(x); }
	assert.equal(reads.get(join(a, ".claude.json")), 1);
	assert.equal(reads.get(join(b, ".claude.json")), 1);
	assert.equal(reads.get(join(cx, "auth.json")), 1);
	assert.equal(k.ready(by.a), true);
	assert.equal(k.wrongLogin(by.b), undefined);
	assert.equal(k.planOf(by.c), "Pro");
	assert.equal(k.loginEmail(by.c), "c@x.io");

	// A new login (other email) in a: read again, the answer follows.
	writeFileSync(join(a, ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: "other@x.io" } }));
	utimesSync(join(a, ".claude.json"), new Date(), new Date(Date.now() + 5000));
	assert.equal(k.wrongLogin(by.a), "other@x.io");
	assert.equal(k.wrongLogin(by.a), "other@x.io");
	assert.equal(reads.get(join(a, ".claude.json")), 2);
	// Signed out (oauthAccount gone): not ready.
	writeFileSync(join(a, ".claude.json"), JSON.stringify({}));
	utimesSync(join(a, ".claude.json"), new Date(), new Date(Date.now() + 10000));
	assert.equal(k.ready(by.a), false);
	assert.equal(k.loginEmail(by.a), undefined);
	assert.equal(reads.get(join(a, ".claude.json")), 3);
});
