// @area models @speed commit
// 2026-12-25 (phi takes the accounts routes): scripts/accounts.mjs is how phi lists and removes accounts. Its rows, exit codes and
// error texts are what phi relies on. No credential may leave it, and a keychain that does not answer is `unknown`, not signed out.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { claudeKeychainService } from "../../plugins/account/accounts.ts";

const script = fileURLToPath(new URL("../../scripts/accounts.mjs", import.meta.url)), mac = process.platform === "darwin";
const SECRET = "FAKESECRET", jwt = `eyJhbGciOiJub25lIn0.${Buffer.from(JSON.stringify({ email: "cx@example.com" })).toString("base64url")}.${SECRET}`;
const login = (o = {}) => JSON.stringify({ claudeAiOauth: { accessToken: `sk-ant-oat01-${SECRET}`, refreshToken: `sk-ant-ort01-${SECRET}`, expiresAt: Date.now() + 3600_000, refreshTokenExpiresAt: Date.now() + 86400_000, ...o } });
function scratch(t) {
	const root = mkdtempSync(join(tmpdir(), "phi-acc-cmd-")), home = join(root, "phi"), bin = join(root, "bin"), kc = join(root, "kc"), calls = join(root, "calls");
	t.after(() => rmSync(root, { recursive: true, force: true }));
	for (const d of [home, bin, kc]) mkdirSync(d);
	// Keychain stand-in: an item is <kc>/<service>; "slow" hangs, "broken" fails with the credential in its error text.
	const stub = (name, body) => { writeFileSync(join(bin, name), `#!/bin/sh\necho "${name} $*" >> "${calls}"\n${body}\n`); chmodSync(join(bin, name), 0o700); };
	stub("security", `f="${kc}/$3"; [ -f "$f" ] || exit 44\ncase "$(cat "$f")" in slow) exec sleep 20;; broken) echo "${SECRET}" >&2; exit 51;; esac\ncat "$f"`);
	stub("agy", "exit 0"); stub("tmux", "exit 1");
	const claude = (id, item) => {
		const dir = join(root, id); mkdirSync(dir); writeFileSync(join(dir, ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: `${id}@example.com` } }));
		if (item !== undefined) writeFileSync(join(kc, claudeKeychainService(dir)), item);
		return { id, label: id, configDir: dir };
	};
	const codex = join(root, "cx"); mkdirSync(codex); writeFileSync(join(codex, "auth.json"), JSON.stringify({ tokens: { id_token: jwt, access_token: jwt, refresh_token: SECRET, account_id: "acct" } }));
	const save = accounts => writeFileSync(join(home, "config.json"), JSON.stringify({ accounts }));
	const run = (...args) => {
		const at = Date.now(), r = spawnSync(process.execPath, [script, ...args], { encoding: "utf8", env: { ...process.env, HOME: root, PHI_HOME: home, PHI_AGY: join(bin, "agy"), PHI_HELM_SESSIONS: join(root, "helm"), PATH: `${bin}:${process.env.PATH}` } });
		assert.ok(!`${r.stdout}${r.stderr}`.includes(SECRET), "no credential in the output");
		return { code: r.status, body: JSON.parse(r.stdout), ms: Date.now() - at, stderr: r.stderr };
	};
	const started = () => existsSync(calls) ? readFileSync(calls, "utf8").trim().split("\n") : [];
	return { root, home, claude, codex: { id: "cx", label: "cx", provider: "codex", dir: codex }, save, run, started };
}
const states = r => Object.fromEntries(r.body.accounts.map(a => [a.id, a.state]));

test("list prints the rows, without a credential, and starts neither agy nor tmux", t => {
	const s = scratch(t); s.save([s.claude("live", login()), s.codex]);
	const r = s.run("list");
	assert.equal(r.code, 0, r.stderr);
	assert.deepEqual(r.body.accounts.map(a => [a.id, a.label, a.provider]), [["live", "live", "claude"], ["cx", "cx", "codex"], ["google-agy", "Google (Antigravity)", "google"]]);
	assert.equal(states(r)["google-agy"], "unknown", "agy's answer is not saved yet");
	assert.deepEqual(s.started().filter(l => !l.startsWith("security ")), []);
});

test("keychain: an ended login is signed out; no answer or an error is unknown; the reads run at the same time", { skip: !mac && "keychain is macOS only" }, t => {
	const s = scratch(t);
	s.save([s.claude("live", login()), s.claude("ended", login({ refreshTokenExpiresAt: 1000 })), s.claude("broken", "broken"), s.claude("slow1", "slow"), s.claude("slow2", "slow"), s.claude("slow3", "slow")]);
	const r = s.run("list"), by = Object.fromEntries(r.body.accounts.map(a => [a.id, a]));
	assert.equal(r.code, 0, r.stderr);
	assert.equal(by.ended.state, "signedOut"); assert.ok(by.ended.signIn);
	for (const id of ["live", "broken", "slow1", "slow2", "slow3"]) { assert.equal(by[id].state, "unknown", id); assert.equal(by[id].signIn, undefined, `${id}: no false Sign in`); }
	assert.equal(s.started().filter(l => l.startsWith("security ")).length, 6, "one read per account");
	assert.ok(r.ms < 8_500, `three 3 s limits one after another take over 9 s; took ${r.ms} ms`);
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
