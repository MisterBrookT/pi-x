// @area models @speed pr
// @passes-on-base config PR 2a: fixture moved from the old accounts.json/knobs form to config.json (strict schema), behavior unchanged
// brook 2026-11-27: "Refresh directly: replace renewWithClaude's `claude -p` with a direct POST to
// https://platform.claude.com/v1/oauth/token ... Write the new access_token, refresh_token, expiresAt ... back into the SAME
// place Claude Code reads ... merging over the existing JSON ... invalid_grant (except account_on_hold) = login ended."
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, chmod, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
const exec = promisify(execFile);
const auth = resolve("plugins/phi-anthropic/claude-auth.ts");
const { claudeKeychainService } = await import(auth);

// A fake macOS `security`: find (-w: the stored JSON; without: the attributes with "acct") and `-i` (commands on stdin).
const fakeSecurity = (store, log) => `#!${process.execPath}
const fs=require('fs'),path=require('path'),store=${JSON.stringify(store)},log=${JSON.stringify(log)};
const file=s=>path.join(store,encodeURIComponent(s));const a=process.argv.slice(2);
fs.appendFileSync(log,a.join(' ').replace(/-X [0-9a-f]+/,'-X <hex>')+'\\n');
if(a[0]==='find-generic-password'){const s=a[a.indexOf('-s')+1];if(!fs.existsSync(file(s)))process.exit(44);
 if(a.includes('-w'))process.stdout.write(fs.readFileSync(file(s),'utf8')+'\\n');else process.stdout.write('    "acct"<blob>="brook-acct"\\n    "svce"<blob>="'+s+'"\\n');process.exit(0);}
if(a[0]==='-i'){let input='';process.stdin.on('data',d=>input+=d);process.stdin.on('end',()=>{
 const m=/add-generic-password -U -a "([^"]*)" -s "([^"]*)" -X ([0-9a-f]+)/.exec(input);if(!m)process.exit(3);
 fs.appendFileSync(log,'acct='+m[1]+'\\n');fs.writeFileSync(file(m[2]),Buffer.from(m[3],'hex').toString('utf8'));});return;}
process.exit(1);`;

async function fixture(t, oauth, reply) {
	const root = await mkdtemp(join(tmpdir(), "direct-refresh-"));
	t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));
	const phi = join(root, "phi"), profile = join(root, "profile"), bin = join(root, "bin"), store = join(root, "store");
	for (const d of [phi, profile, bin, store]) await mkdir(d);
	await writeFile(join(phi, "config.json"), JSON.stringify({ accounts: [{ id: "good", configDir: profile }] }));
	await writeFile(join(profile, ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: "x" } }));
	const service = claudeKeychainService(profile), log = join(root, "security.log"), claudeCalls = join(root, "claude-calls");
	const credential = { claudeAiOauth: { accessToken: "sk-ant-oat01-old", refreshToken: "sk-ant-ort01-old", expiresAt: Date.now() + 60_000, scopes: ["user:inference"], subscriptionType: "max", ...oauth }, mcpOAuth: { keep: 1 } };
	if (process.platform === "darwin") await writeFile(join(store, encodeURIComponent(service)), JSON.stringify(credential));
	else await writeFile(join(profile, ".credentials.json"), JSON.stringify(credential));
	await writeFile(join(bin, "security"), fakeSecurity(store, log)); await chmod(join(bin, "security"), 0o700);
	await writeFile(join(bin, "claude"), `#!/bin/sh\necho call >> '${claudeCalls}'\n`); await chmod(join(bin, "claude"), 0o700);
	const requests = [];
	const server = createServer((req, res) => {
		let body = ""; req.on("data", d => body += d); req.on("end", () => {
			const parsed = JSON.parse(body); requests.push({ body: parsed, headers: req.headers });
			const [status, json] = reply(parsed, requests.length);
			setTimeout(() => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(json)); }, 150);
		});
	});
	await new Promise(r => server.listen(0, "127.0.0.1", r));
	t.after(() => server.close());
	const env = { PATH: `${bin}:/usr/bin:/bin`, HOME: root, PHI_HOME: phi, PHI_CLAUDE_TOKEN_URL: `http://127.0.0.1:${server.address().port}/v1/oauth/token` };
	const run = body => exec(process.execPath, ["--input-type=module", "-e", `import assert from 'node:assert/strict';import ${JSON.stringify(resolve("tests/account/phi-host.mjs"))};import {readClaudeToken,claudeAuth} from ${JSON.stringify(auth)};${body}`], { env, timeout: 15000 });
	const stored = async () => JSON.parse(await readFile(process.platform === "darwin" ? join(store, encodeURIComponent(service)) : join(profile, ".credentials.json"), "utf8"));
	return { root, profile, run, requests, stored, log, claudeCalls, phi };
}
const ok = () => [200, { access_token: "sk-ant-oat01-new", refresh_token: "sk-ant-ort01-new", expires_in: 28800, refresh_token_expires_in: 86400, token_type: "Bearer" }];

test("a token within 5 minutes of expiry refreshes over HTTP, writes back to the same place and keeps other fields", async t => {
	const f = await fixture(t, {}, ok);
	const before = Date.now();
	const { stdout } = await f.run(`process.stdout.write(await readClaudeToken(${JSON.stringify(f.profile)}))`);
	assert.equal(stdout, "sk-ant-oat01-new");
	assert.equal(f.requests.length, 1);
	const { body, headers } = f.requests[0];
	assert.equal(body.grant_type, "refresh_token");
	assert.equal(body.refresh_token, "sk-ant-ort01-old");
	assert.equal(body.client_id, "9d1c250a-e61b-44d9-88ed-5944d1962f5e");
	assert.equal(body.scope, "user:profile user:inference user:sessions:claude_code user:mcp_servers user:file_upload user:plugins");
	assert.equal(headers.accept, "application/json, text/plain, */*");
	assert.match(headers["user-agent"], /^axios\/\d+\.\d+\.\d+$/);
	const c = await f.stored();
	assert.equal(c.claudeAiOauth.accessToken, "sk-ant-oat01-new");
	assert.equal(c.claudeAiOauth.refreshToken, "sk-ant-ort01-new");
	assert.ok(c.claudeAiOauth.expiresAt >= before + 28800_000 && c.claudeAiOauth.expiresAt <= Date.now() + 28800_000);
	assert.ok(c.claudeAiOauth.refreshTokenExpiresAt >= before + 86400_000);
	assert.equal(c.claudeAiOauth.subscriptionType, "max");
	assert.deepEqual(c.claudeAiOauth.scopes, ["user:inference"]);
	assert.deepEqual(c.mcpOAuth, { keep: 1 });
	assert.equal(existsSync(f.claudeCalls), false, "no claude process");
	if (process.platform === "darwin") {
		const log = await readFile(f.log, "utf8");
		assert.match(log, /acct=brook-acct/, "same keychain account");
		assert.ok(!/sk-ant/.test(log), "token never on a command line");
	}
});

test("a token with more than 5 minutes left is not refreshed", async t => {
	const f = await fixture(t, { expiresAt: Date.now() + 10 * 60_000 }, ok);
	await f.run(`assert.equal(await readClaudeToken(${JSON.stringify(f.profile)}),'sk-ant-oat01-old')`);
	assert.equal(f.requests.length, 0);
});

test("concurrent processes refresh once", async t => {
	const f = await fixture(t, { expiresAt: 0 }, ok);
	const body = `assert.equal(await readClaudeToken(${JSON.stringify(f.profile)}),'sk-ant-oat01-new');`;
	await Promise.all([f.run(body), f.run(body), f.run(body)]);
	assert.equal(f.requests.length, 1);
	assert.equal(existsSync(f.claudeCalls), false);
});

test("invalid_scope retries once without scope", async t => {
	const f = await fixture(t, { expiresAt: 0 }, (b, n) => n === 1 ? [400, { error: "invalid_scope" }] : ok());
	await f.run(`assert.equal(await readClaudeToken(${JSON.stringify(f.profile)}),'sk-ant-oat01-new');`);
	assert.equal(f.requests.length, 2);
	assert.ok(f.requests[0].body.scope);
	assert.equal(f.requests[1].body.scope, undefined);
});

test("invalid_grant ends the login: marked ended, signed out, never retried", async t => {
	const f = await fixture(t, { expiresAt: 0 }, () => [400, { error: "invalid_grant", error_description: "Refresh token expired" }]);
	await f.run(`await assert.rejects(readClaudeToken(${JSON.stringify(f.profile)}),e=>/signed out/i.test(e.message)&&!/sk-ant/.test(e.message));`);
	const c = await f.stored();
	assert.ok(c.claudeAiOauth.loginEnded, "credential marked ended");
	assert.equal(c.claudeAiOauth.subscriptionType, "max");
	await f.run(`await assert.rejects(readClaudeToken(${JSON.stringify(f.profile)}));assert.equal(await claudeAuth.check({signal:new AbortController().signal}),undefined);`);
	assert.equal(f.requests.length, 1, "no second refresh of an ended login");
});

test("invalid_grant with account_on_hold is not an ended login", async t => {
	const f = await fixture(t, { expiresAt: 0 }, () => [400, { error: "invalid_grant", error_description: "account_on_hold" }]);
	await f.run(`await assert.rejects(readClaudeToken(${JSON.stringify(f.profile)}));`);
	assert.equal((await f.stored()).claudeAiOauth.loginEnded, undefined);
});

test("an already ended login (Claude Code's loginEnded, empty tokens) is signed out without a request", async t => {
	const f = await fixture(t, { loginEnded: "time_limit", accessToken: "", refreshToken: "", expiresAt: 0 }, ok);
	await f.run(`await assert.rejects(readClaudeToken(${JSON.stringify(f.profile)}),/signed out/i);`);
	assert.equal(f.requests.length, 0);
});
