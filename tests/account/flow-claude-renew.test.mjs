// @area models @speed commit
// brook 2026-12-19 (~/.phi/workers/claude-renew.md): "a hub job like codex-renew.ts for Claude. Every 5 min, renew each
// enabled Claude login whose expiresAt is < 30 min away, through readClaudeToken/renewWithClaude (it already has a lock and
// merges with what is stored), whether or not the account is routable. Retry after 5 min on failure, not 1 h. Record
// failures in a kv like 'codex-renew' so /account shows them." And: "Same email-mismatch refusal for Claude
// (oauthAccount.emailAddress vs the account's email)." One log line per renewal or failure, never a token.
import "./phi-host.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
const T = mkdtempSync(join(tmpdir(), "claude-renew-"));
process.env.HOME = T; process.env.PHI_HOME = join(T, ".phi"); process.env.PHI_AGY = ""; process.env.PHI_HELM_SESSIONS = join(T, "helm");
mkdirSync(process.env.PHI_HOME, { recursive: true });

// A fake macOS `security` over a folder of items (find -w: the JSON; -i: add-generic-password from stdin, hex).
const bin = join(T, "bin"), store = join(T, "store"); mkdirSync(bin); mkdirSync(store);
writeFileSync(join(bin, "security"), `#!${process.execPath}
const fs=require('fs'),path=require('path'),store=${JSON.stringify(store)};const file=s=>path.join(store,encodeURIComponent(s));const a=process.argv.slice(2);
if(a[0]==='find-generic-password'){const s=a[a.indexOf('-s')+1];if(!fs.existsSync(file(s)))process.exit(44);
 if(a.includes('-w'))process.stdout.write(fs.readFileSync(file(s),'utf8')+'\\n');else process.stdout.write('    "acct"<blob>="brook"\\n');process.exit(0);}
if(a[0]==='-i'){let input='';process.stdin.on('data',d=>input+=d);process.stdin.on('end',()=>{const m=/-s "([^"]*)" -X ([0-9a-f]+)/.exec(input);fs.writeFileSync(file(m[1]),Buffer.from(m[2],'hex').toString('utf8'));});return;}
process.exit(1);`);
chmodSync(join(bin, "security"), 0o700);
process.env.PATH = `${bin}:${process.env.PATH}`;

// The fake token endpoint: answers by refresh token.
const asked = [];
let answer = rt => [200, { access_token: `sk-ant-oat01-new-${rt}`, refresh_token: `${rt}-2`, expires_in: 8 * 3600 }];
const server = createServer((req, res) => { let b = ""; req.on("data", d => b += d); req.on("end", () => { const rt = JSON.parse(b).refresh_token; asked.push(rt); const [s, j] = answer(rt); res.writeHead(s, { "content-type": "application/json" }); res.end(JSON.stringify(j)); }); });
await new Promise(r => server.listen(0, "127.0.0.1", r));
process.env.PHI_CLAUDE_TOKEN_URL = `http://127.0.0.1:${server.address().port}/v1/oauth/token`;
test.after(() => server.close());

const K = await import("../../plugins/account/accounts.ts");
const { renewClaudeLogins, claudeRenewalProblem } = await import("../../plugins/account/claude-renew.ts");
const H = await import("../../plugins/account/hub.ts");
const { accountRows } = await import("../../plugins/account/account-rows.ts");

// A fake clock three days ahead: these logins are only near their end by it, never by the real one.
let now = Date.now() + 3 * 86400_000;
const MIN = 60_000, item = dir => join(store, encodeURIComponent(K.claudeKeychainService(dir)));
const stored = dir => process.platform === "darwin" ? JSON.parse(readFileSync(item(dir), "utf8")) : JSON.parse(readFileSync(join(dir, ".credentials.json"), "utf8"));
function profile(id, expiresAt, email = `${id}@x.io`, extra = {}) {
	const d = join(T, `.claude-${id}`); mkdirSync(d, { recursive: true });
	writeFileSync(join(d, ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: email } }));
	const cred = JSON.stringify({ claudeAiOauth: { accessToken: `sk-ant-oat01-${id}`, refreshToken: `rt-${id}`, expiresAt, subscriptionType: "max", ...extra }, mcpOAuth: { keep: 1 } });
	if (process.platform === "darwin") writeFileSync(item(d), cred); else writeFileSync(join(d, ".credentials.json"), cred);
	return d;
}
const dirs = {
	near: profile("near", now + 10 * MIN), far: profile("far", now + 2 * 3600_000), dead: profile("dead", now + 20 * MIN),
	flaky: profile("flaky", now + 5 * MIN), wrong: profile("wrong", now + 5 * MIN, "someone@else.io"), swap: profile("swap", now + 5 * MIN),
	off: profile("off", now + 5 * MIN), ended: profile("ended", now + 5 * MIN, undefined, { loginEnded: "invalid_grant" }),
};
writeFileSync(join(process.env.PHI_HOME, "config.json"), JSON.stringify({ accounts: Object.entries(dirs).map(([id, configDir]) => ({ id, label: id, configDir, email: `${id}@x.io`, ...(id === "off" ? { disabled: true } : {}) })) }));
K.markDead(K.inventory().find(a => a.id === "dead"));

test("renews each enabled login under 30 min from its end, routable or not; refuses another email; one log line each, never a token", async () => {
	answer = rt => rt === "rt-flaky" ? [500, { error: "server_error" }] : rt === "rt-swap" ? [200, { access_token: "sk-ant-oat01-other", refresh_token: "rt-other", expires_in: 8 * 3600, account: { email_address: "other@x.io" } }] : [200, { access_token: `sk-ant-oat01-new-${rt}`, refresh_token: `${rt}-2`, expires_in: 8 * 3600 }];
	const before = { wrong: stored(dirs.wrong), swap: stored(dirs.swap), off: stored(dirs.off) }, lines = [];
	const out = Object.fromEntries((await renewClaudeLogins(l => lines.push(l), { now: () => now })).map(r => [r.id, r.status]));
	assert.deepEqual(asked.sort(), ["rt-dead", "rt-flaky", "rt-near", "rt-swap"], "never far (2 h left), wrong (another email), off, ended");
	assert.deepEqual(out, { near: "renewed", far: "fresh", dead: "renewed", flaky: "failed", wrong: "failed", swap: "failed" });
	assert.equal(stored(dirs.near).claudeAiOauth.accessToken, "sk-ant-oat01-new-rt-near");
	assert.equal(stored(dirs.near).claudeAiOauth.expiresAt, now + 8 * 3600_000, "the fake clock sets the new end");
	assert.deepEqual(stored(dirs.near).mcpOAuth, { keep: 1 }, "merged over what is stored");
	assert.deepEqual(stored(dirs.wrong), before.wrong, "another login in the dir: nothing written");
	assert.deepEqual(stored(dirs.swap), before.swap, "a refresh answer for another login: nothing written");
	assert.deepEqual(stored(dirs.off), before.off);
	assert.equal(lines.length, 5, lines.join("\n"));
	assert.ok(!/sk-ant|rt-/.test(lines.join("\n")), "no token in the log");
	assert.match(lines.join("\n"), /claude login wrong renewal failed: login is someone@else\.io, expected wrong@x\.io; not renewed/);
	assert.match(claudeRenewalProblem("flaky"), /renewal failed: HTTP 500/);
	const rows = Object.fromEntries(accountRows(now).map(r => [r.id, r]));
	assert.match(rows.flaky.problem, /renewal failed: HTTP 500/); assert.ok(rows.flaky.signIn);
	assert.match(rows.swap.problem, /other@x\.io, expected swap@x\.io; not renewed/);
	assert.equal(rows.near.problem, undefined);
});

test("a failure is retried on the next run 5 min later (not an hour), and a renewal clears it", async () => {
	answer = rt => [200, { access_token: `sk-ant-oat01-new-${rt}`, refresh_token: `${rt}-2`, expires_in: 8 * 3600 }];
	asked.length = 0; now += 5 * MIN;
	const out = Object.fromEntries((await renewClaudeLogins(() => {}, { now: () => now })).map(r => [r.id, r.status]));
	assert.ok(asked.includes("rt-flaky")); assert.equal(out.flaky, "renewed");
	assert.equal(claudeRenewalProblem("flaky"), undefined);
	assert.equal(out.near, "fresh", "renewed 5 min ago: 8 h left");
});

test("a new login clears a failure without a renewal", async () => {
	assert.ok(claudeRenewalProblem("wrong"));
	profile("wrong", now + 8 * 3600_000, "wrong@x.io"); K.forgetLoginStates();
	assert.equal(claudeRenewalProblem("wrong"), undefined);
});

test("the usage poll never renews: the job is the one renewal path", async () => {
	const src = readFileSync(join(import.meta.dirname, "../../plugins/phi-anthropic/account-usage.ts"), "utf8");
	assert.doesNotMatch(src, /readClaudeToken|renewWithClaude|renewClaudeLogin/);
	assert.match(readFileSync(join(import.meta.dirname, "../../plugins/account/hub.ts"), "utf8"), /startClaudeRenew\(log\)/);
	assert.ok(!existsSync(join(T, ".phi", "claude-renew-near.lock")), "the lock is released");
});
