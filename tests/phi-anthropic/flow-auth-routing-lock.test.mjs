// @area models @speed pr
// @passes-on-base config PR 2a: fixture moved from the old accounts.json/knobs form to config.json (strict schema), behavior unchanged
import test from "node:test";
import assert from "node:assert/strict";
import {
	mkdtemp,
	mkdir,
	writeFile,
	readFile,
	appendFile,
	chmod,
	rm,
	utimes,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { phiState, seed } from "../helpers/phi-state.mjs";
const exec = promisify(execFile);
const auth = resolve(
	process.env.PHI_TEST_AUTH_MODULE || "plugins/phi-anthropic/claude-auth.ts",
);
async function fixture(
	t,
	{ expires = 0, disabled = false, denied = false } = {},
) {
	const root = await mkdtemp(join(tmpdir(), "auth-routing-lock-"));
	t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));
	const phi = join(root, "phi"),
		profile = join(root, "profile"),
		bin = join(root, "bin");
	for (const dir of [phi, profile, bin]) await mkdir(dir);
	await writeFile(
		join(phi, "config.json"),
		JSON.stringify({
			accounts: [
				{ id: "own", disabled: true },
				{ id: "good", configDir: profile, disabled },
			],
		}),
	);
	if (denied)
		seed(phi, "accounts-health.json", {
			good: { reason: "oauth_org_denied", status: 403, at: Date.now() },
		});
	await writeFile(
		join(profile, ".credentials.json"),
		JSON.stringify({
			claudeAiOauth: {
				accessToken: "sk-ant-oat01-fixture-old",
				refreshToken: "sk-ant-ort01-fixture",
				expiresAt: expires,
			},
		}),
	);
	const calls = join(root, "calls");
	// brook 11-27: renewal is a direct POST to the token endpoint (fake server below), written back through `security -i`.
	const cred = join(profile, ".credentials.json");
	const security = `#!${process.execPath}\nconst fs=require('fs');const a=process.argv.slice(2);if(a[0]==='-i'){let i='';process.stdin.on('data',d=>i+=d);process.stdin.on('end',()=>{const m=/-X ([0-9a-f]+)/.exec(i);fs.writeFileSync(${JSON.stringify(cred)},Buffer.from(m[1],'hex').toString())});return}if(!a.includes('-w')){process.stdout.write('"acct"<blob>="x"\\n');process.exit(0)}if(process.argv[4]==='Claude Code-credentials')process.exit(9);try{if(fs.readFileSync(${JSON.stringify(join(root, "dead-service"))},'utf8')===process.argv[4])process.exit(0)}catch{}process.stdout.write(fs.readFileSync(${JSON.stringify(cred)},'utf8'));`;
	await writeFile(join(bin, "security"), security);
	await chmod(join(bin, "security"), 0o700);
	await writeFile(join(bin, "claude"), `#!/bin/sh\necho claude >> '${calls}.claude'\n`);
	await chmod(join(bin, "claude"), 0o700);
	const server = createServer((req, res) => {
		let b = ""; req.on("data", d => b += d); req.on("end", async () => {
			await appendFile(calls, "renew\n");
			const [status, body] = await (f.reply ?? (() => [200, { access_token: "sk-ant-oat01-fixture-fresh", refresh_token: "r2", expires_in: 3600 }]))();
			setTimeout(() => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); }, 300);
		});
	});
	await new Promise(r => server.listen(0, "127.0.0.1", r));
	t.after(() => server.close());
	const env = { PATH: bin + ":" + process.env.PATH, HOME: root, PHI_HOME: phi, PHI_CLAUDE_TOKEN_URL: `http://127.0.0.1:${server.address().port}/t` };
	const run = (body) =>
		exec(
			process.execPath,
			[
				"--input-type=module",
				"-e",
				`import assert from 'node:assert/strict';import ${JSON.stringify(resolve("tests/account/phi-host.mjs"))};import {readClaudeToken,claudeAuth} from ${JSON.stringify(auth)};${body}`,
			],
			{ env, timeout: 15000 },
		);
	const renewCount = async () => {
		try {
			return ((await readFile(calls, "utf8")).match(/renew/g) ?? []).length;
		} catch {
			return 0;
		}
	};
	const f = { root, phi, profile, env, run, renewCount, claudeRan: () => readFile(calls + ".claude", "utf8").then(() => true, () => false) };
	return f;
}
test("native auth resolves/checks the routable profile, never the disabled default login", async (t) => {
	const f = await fixture(t, { expires: Date.now() + 3600000 });
	await f.run(
		`assert.ok(await claudeAuth.check({signal:new AbortController().signal}));assert.equal((await claudeAuth.resolve({signal:new AbortController().signal})).auth.apiKey,'sk-ant-oat01-fixture-old');`,
	);
	assert.equal(await f.renewCount(), 0);
});
// brook 11-26: the first routable login was signed out (empty keychain item); check() looked only at it, so new sessions
// and 4u's helpers said "No API key found for phi-anthropic" while two other logins were fine. Any ready login counts.
test("check passes when the first routable login is signed out but another is ready", async (t) => {
	const f = await fixture(t, { expires: Date.now() + 3600000 });
	const dead = join(f.root, "dead"); await mkdir(dead); await writeFile(join(dead, ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: "x@y" } }));
	const { claudeKeychainService } = await import(auth);
	await writeFile(join(f.root, "dead-service"), claudeKeychainService(dead)); /* the fake keychain prints "" for it */
	await writeFile(join(f.phi, "config.json"), JSON.stringify({ accounts: [{ id: "own", disabled: true }, { id: "dead", configDir: dead }, { id: "good", configDir: f.profile }] }));
	await f.run(`assert.ok(await claudeAuth.check({signal:new AbortController().signal}));`);
});
test("a token within 5 minutes of expiry is renewed, not sent into a stream", async (t) => {
	const f = await fixture(t, { expires: Date.now() + 4 * 60000 });
	await f.run(
		`assert.equal(await readClaudeToken(${JSON.stringify(f.profile)}),'sk-ant-oat01-fixture-fresh');`,
	);
	assert.equal(await f.renewCount(), 1);
});
test("cross-process contenders renew once and reread the shared credential", async (t) => {
	const f = await fixture(t);
	const body = `assert.equal(await readClaudeToken(${JSON.stringify(f.profile)}),'sk-ant-oat01-fixture-fresh');`;
	await Promise.all([f.run(body), f.run(body), f.run(body)]);
	assert.equal(await f.renewCount(), 1);
});
for (const state of ["disabled", "denied"])
	test(`${state} profiles cannot launch a renewal even via a stale direct caller`, async (t) => {
		const f = await fixture(t, { [state]: true });
		await f.run(
			`await assert.rejects(readClaudeToken(${JSON.stringify(f.profile)}),/unavailable|not routable/);`,
		);
		assert.equal(await f.renewCount(), 0);
	});
test("usage poll reads every logged-in account (brook 11-04: not only the first), once per 4 min, skipping disabled ones", async (t) => {
	const f = await fixture(t, { expires: Date.now() + 3600000 });
	await writeFile(
		join(f.phi, "config.json"),
		JSON.stringify({
			accounts: [
				{ id: "own", disabled: true },
				{ id: "good", configDir: f.profile },
				{ id: "other", configDir: f.profile },
			],
		}),
	);
	await f.run(
		`const {pollAccountUsage}=await import(${JSON.stringify(resolve("plugins/phi-anthropic/account-usage.ts"))});let calls=0;globalThis.fetch=async()=>{calls++;return Response.json({five_hour:{utilization:20},seven_day:{utilization:45}});};await pollAccountUsage(new AbortController().signal);await pollAccountUsage(new AbortController().signal);assert.equal(calls,2);`,
	);
	const usage = phiState(f.phi, "accounts-usage.json");
	assert.equal(usage.good.left, 55);
	assert.equal(usage.other.left, 55);
	assert.equal(usage.own, undefined);
	assert.equal(await f.renewCount(), 0);
});
test("an empty routable plan fails without falling back to the disabled default login", async (t) => {
	const f = await fixture(t, { disabled: true });
	await f.run(
		`assert.equal(await claudeAuth.check({signal:new AbortController().signal}),undefined);await assert.rejects(claudeAuth.resolve({signal:new AbortController().signal}),/no routable/);`,
	);
	assert.equal(await f.renewCount(), 0);
});

test("failed renewal releases its lock and hides the server's answer", async (t) => {
	const f = await fixture(t);
	f.reply = () => [500, { error: "server_error", error_description: "private-server-output" }];
	await f.run(
		`await assert.rejects(readClaudeToken(${JSON.stringify(f.profile)}),error=>/refresh failed/.test(error.message)&&!error.message.includes('private-server-output'));`,
	);
	await assert.rejects(readFile(join(f.phi, "claude-renew-good.lock")), {
		code: "ENOENT",
	});
	assert.equal(await f.claudeRan(), false);
});

test("renewal cleanup cannot remove a replacement owner's lock", async (t) => {
	const f = await fixture(t),
		lock = join(f.phi, "claude-renew-good.lock");
	f.reply = async () => { await writeFile(lock, "replacement-owner"); return [200, { access_token: "sk-ant-oat01-fixture-fresh", expires_in: 3600 }]; };
	await f.run(`await readClaudeToken(${JSON.stringify(f.profile)});`);
	assert.equal(await readFile(lock, "utf8"), "replacement-owner");
});

test("stale renewal locks are reclaimed and cleaned after successful renewal", async (t) => {
	const f = await fixture(t),
		lock = join(f.phi, "claude-renew-good.lock");
	await writeFile(lock, "stale");
	const old = new Date(Date.now() - 61000);
	await utimes(lock, old, old);
	await f.run(`await readClaudeToken(${JSON.stringify(f.profile)});`);
	assert.equal(await f.renewCount(), 1);
	await assert.rejects(readFile(lock), { code: "ENOENT" });
});
