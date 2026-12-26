// @area models @speed commit
// @passes-on-base the macOS-only test only moved into its own @mac file (phi 2026-12-26); no behaviour changed
// 2026-12-25 (phi takes the accounts routes): scripts/accounts.mjs is how phi lists and removes accounts. Its rows, exit codes and
// error texts are what phi relies on. No credential may leave it, and a keychain that does not answer is `unknown`, not signed out.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { login, scratch, states } from "./accounts-scratch.mjs";

test("list prints the rows, without a credential, and starts neither agy nor tmux", t => {
	const s = scratch(t); s.save([s.claude("live", login()), s.codex]);
	const r = s.run("list");
	assert.equal(r.code, 0, r.stderr);
	assert.deepEqual(r.body.accounts.map(a => [a.id, a.label, a.provider]), [["live", "live", "claude"], ["cx", "cx", "codex"], ["google-agy", "Google (Antigravity)", "google"]]);
	assert.equal(states(r)["google-agy"], "unknown", "agy's answer is not saved yet");
	assert.deepEqual(s.started().filter(l => !l.startsWith("security ")), []);
});

test("remove takes the account off the list and keeps its files", t => {
	const s = scratch(t), live = s.claude("live", login()); s.save([live, s.codex]);
	const r = s.run("remove", "--id", "cx");
	assert.equal(r.code, 0, r.stderr);
	assert.ok(!r.body.accounts.some(a => a.id === "cx"));
	assert.deepEqual(JSON.parse(readFileSync(join(s.home, "config.json"), "utf8")).accounts.map(a => a.id), ["live"]);
	assert.ok(existsSync(join(s.codex.dir, "auth.json")));
});

test("a refused call exits 2 with only the page's error text, and changes nothing", t => {
	const s = scratch(t); s.save([s.codex]);
	const file = join(s.home, "config.json"), before = readFileSync(file, "utf8");
	for (const [args, error] of [
		[["remove", "--id", "nobody"], /^Unknown account$/], [["remove", "--id", "google-agy"], /^Unknown account$/],
		[["remove"], /^remove needs --id <id>$/], [["remove", "cx"], /^remove needs --id <id>$/], [["list", "x"], /^unknown argument x$/], [[], /^unknown command$/],
	]) {
		const r = s.run(...args);
		assert.equal(r.code, 2, JSON.stringify([args, r])); assert.deepEqual(Object.keys(r.body), ["error"]); assert.match(r.body.error, error);
	}
	assert.equal(readFileSync(file, "utf8"), before);
	writeFileSync(file, "{ not json");
	const r = s.run("list");
	assert.equal(r.code, 2); assert.deepEqual(Object.keys(r.body), ["error"]);
});
