// @area models @speed commit
// brook 2026-12-19: "Codex login guard. At 16:47 the ChatGPT desktop app signed in to ~/.codex as work@team.example,
// which is phi's apple account dir; apple has no email pin, so wrongLogin() can't flag it, and codexToken()/codex-renew
// happily renew whatever login sits in the dir. A phi Codex account must not use ~/.codex ... shows a problem 'shared
// with the ChatGPT app; sign in again to ~/.codex-<id>' ... each codex account gets an email ... the first successful
// sign-in check records it ... renewal and sign-in only ever write their own account's dir and refuse a mismatch ...
// 'login in <dir> is <got>, expected <want>; not renewed' ... Two accounts whose dirs hold the same login are flagged."
import "./phi-host.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const T = mkdtempSync(join(tmpdir(), "codex-guard-"));
process.env.HOME = T; process.env.PHI_HOME = join(T, ".phi"); process.env.PHI_AGY = ""; process.env.PHI_HELM_SESSIONS = join(T, "helm");
mkdirSync(process.env.PHI_HOME, { recursive: true });
const bin = join(T, "bin"); mkdirSync(bin);
writeFileSync(join(bin, "security"), "#!/bin/sh\nexit 44\n"); chmodSync(join(bin, "security"), 0o700);
process.env.PATH = `${bin}:${process.env.PATH}`;

const DAY = 86400_000, now = Date.now();
const jwt = c => `h.${Buffer.from(JSON.stringify(c)).toString("base64url")}.s`;
const AUTH = "https://api.openai.com/auth";
/** A Codex home signed in as `email` (ChatGPT account `acct`), its access token ending at `exp`. */
function home(name, email, acct, exp = now + DAY) {
	const d = join(T, name); mkdirSync(d, { recursive: true });
	writeFileSync(join(d, "auth.json"), JSON.stringify({ auth_mode: "chatgpt", tokens: {
		access_token: jwt({ exp: Math.floor(exp / 1000), [AUTH]: { chatgpt_account_id: acct } }),
		id_token: jwt({ email, [AUTH]: { chatgpt_account_id: acct } }), refresh_token: `r-${name}`, account_id: acct } }));
	return d;
}
const raw = d => readFileSync(join(d, "auth.json"), "utf8");
let stamp = 1_000_000; // a new mtime per write: the config cache is keyed by mtime
const config = accounts => { const p = join(process.env.PHI_HOME, "config.json"); writeFileSync(p, JSON.stringify({ accounts })); utimesSync(p, ++stamp, ++stamp); };
const pinned = id => JSON.parse(readFileSync(join(process.env.PHI_HOME, "config.json"), "utf8")).accounts.find(a => a.id === id).email;

const { codexToken } = await import("../../plugins/phi-codex/codex-auth.ts");
const K = await import("../../plugins/account/accounts.ts");
const { renewCodexLogins } = await import("../../plugins/account/codex-renew.ts");
await import("../../plugins/account/hub.ts"); // binds phi's store
const { accountRows } = await import("../../plugins/account/account-rows.ts");
const S = await import("../../plugins/account/signin.ts");
const { accountTable } = await import("../../plugins/account/account-table.ts");

const refreshTo = (email, acct) => async () => Response.json({ access_token: jwt({ exp: Math.floor((now + 10 * DAY) / 1000), [AUTH]: { chatgpt_account_id: acct } }), id_token: jwt({ email, [AUTH]: { chatgpt_account_id: acct } }), refresh_token: "r-new" });

test("codexToken refuses a login of another email in the dir and writes nothing, before any refresh call", async () => {
	const d = home("other", "work@team.example", "acct-crew"), before = raw(d);
	await assert.rejects(codexToken(d, { expect: { email: "apple@x.io" }, marginMs: 2 * DAY, fetch: () => assert.fail("no refresh of someone else's login") }),
		new RegExp(`login in ${d} is work@team.example, expected apple@x.io; not renewed`));
	assert.equal(raw(d), before);
});

test("codexToken refuses a refresh answer for another login and writes nothing", async () => {
	const d = home("swap", "apple@x.io", "acct-apple"), before = raw(d);
	await assert.rejects(codexToken(d, { expect: { email: "apple@x.io" }, marginMs: 2 * DAY, fetch: refreshTo("work@team.example", "acct-crew") }), /is work@team.example, expected apple@x.io; not renewed/);
	assert.equal(raw(d), before);
	const d2 = home("swap2", "apple@x.io", "acct-apple"), b2 = raw(d2);
	await assert.rejects(codexToken(d2, { expect: { accountId: "acct-apple" }, marginMs: 2 * DAY, fetch: refreshTo("apple@x.io", "acct-crew") }), /is acct-crew, expected acct-apple; not renewed/);
	assert.equal(raw(d2), b2);
	// The matching login renews.
	assert.ok(await codexToken(d, { expect: { email: "APPLE@x.io", accountId: "acct-apple" }, marginMs: 2 * DAY, fetch: refreshTo("apple@x.io", "acct-apple") }));
	assert.notEqual(raw(d), before);
});

test("renewal writes only its own dir; a mismatched dir and the shared ~/.codex are left alone; same login in two dirs is flagged", async () => {
	const shared = home(".codex", "app@chatgpt.io", "acct-app");
	const apple = home(".codex-apple", "work@team.example", "acct-crew"), crew = home(".codex-crew", "work@team.example", "acct-crew"), mine = home(".codex-mine", "me@x.io", "acct-me");
	config([
		{ id: "app", label: "app", provider: "codex", dir: shared },
		{ id: "apple", label: "apple", provider: "codex", dir: apple, email: "apple@x.io" },
		{ id: "crew", label: "crew", provider: "codex", dir: crew, email: "work@team.example" },
		{ id: "mine", label: "mine", provider: "codex", dir: mine, email: "me@x.io" },
	]);
	const before = { shared: raw(shared), apple: raw(apple) }, asked = [], lines = [];
	const fetch = async (_u, init) => { const r = new URLSearchParams(init.body).get("refresh_token"); asked.push(r); return refreshTo(r === "r-.codex-mine" ? "me@x.io" : "work@team.example", r === "r-.codex-mine" ? "acct-me" : "acct-crew")(); };
	const out = Object.fromEntries((await renewCodexLogins(l => lines.push(l), { fetch })).map(r => [r.id, r.status]));
	assert.deepEqual(asked.sort(), ["r-.codex-crew", "r-.codex-mine"], "never the shared dir, never a mismatched login");
	assert.equal(out.crew, "renewed"); assert.equal(out.mine, "renewed"); assert.equal(out.apple, "failed"); assert.notEqual(out.app, "renewed");
	assert.equal(raw(shared), before.shared); assert.equal(raw(apple), before.apple);
	assert.ok(!lines.join("\n").match(/h\.ey|r-\./), "no token in the log");
	const rows = Object.fromEntries(accountRows().map(r => [r.id, r]));
	assert.match(rows.app.problem, /shared with the ChatGPT app; sign in again to ~\/\.codex-app/); assert.ok(rows.app.signIn);
	assert.equal(rows.app.state, "signedOut", "a shared dir is not used");
	assert.match(rows.apple.problem, /apple and crew hold the same login/);
	assert.match(rows.crew.problem, /apple and crew hold the same login/);
	assert.equal(K.routable(K.inventory().find(a => a.id === "app")), false);
});

test("~/.codex as a dir: /account names the problem and signs in to ~/.codex-<id>; the sign-in moves the account there", async () => {
	config([{ id: "pear", label: "pear", provider: "codex", dir: join(T, ".codex") }]);
	const a = K.inventory()[0];
	assert.match(K.signinScript(a), new RegExp(`^CODEX_HOME=${join(T, ".codex-pear")} codex login --device-auth`));
	assert.doesNotMatch(K.signinScript(a), new RegExp(`CODEX_HOME=${join(T, ".codex")} `));
	assert.match(K.signinScript({ id: "x", provider: "codex" }), new RegExp(`^CODEX_HOME=${join(T, ".codex-x")} `), "no dir means ~/.codex too: never the default");
	const text = accountTable([{ id: "apple", provider: "codex", state: "signedOut", dir: join(T, ".codex"), problem: "shared with the ChatGPT app; sign in again to ~/.codex-apple", usage: {} }]);
	assert.match(text, /apple: shared with the ChatGPT app; sign in again to ~\/\.codex-apple/);
	assert.match(text, new RegExp(`Sign in apple: CODEX_HOME=${join(T, ".codex-apple")} codex login`));
	const calls = [];
	const deps = { tmux: async args => { calls.push(args); return { code: args.includes("has-session") ? 1 : 0, out: "" }; }, ensure: async () => {} };
	await S.startSignin("pear", deps);
	assert.equal(K.inventory()[0].dir, join(T, ".codex-pear"), "the account moved to its own dir");
	assert.ok(existsSync(join(T, ".codex-pear")) && (statSync(join(T, ".codex-pear")).mode & 0o777) === 0o700);
	assert.ok(!existsSync(join(T, ".codex-pear", "auth.json")), "nothing copied: the new dir starts empty");
	assert.match(calls.find(c => c.includes("new-session")).at(-1), new RegExp(`^CODEX_HOME=${join(T, ".codex-pear")} codex login`));
});

test("sign-in: the first passed check pins the login's email; a later login as another email is refused", async () => {
	const d = home("pin-me", "apple@x.io", "acct-apple");
	config([{ id: "pinme", label: "p", provider: "codex", dir: d }]);
	const deps = { tmux: async args => ({ code: args.includes("capture-pane") || args.includes("has-session") ? 1 : 0, out: "" }), ensure: async () => {}, check: async () => ({ ok: true }) };
	await S.startSignin("pinme", deps); await S.signinStatus("pinme", deps);
	assert.equal(pinned("pinme"), "apple@x.io");
	// The script itself refuses a login as another email: it keeps the session 60 s like a failure.
	assert.match(K.signinScript(K.inventory()[0]), /sleep 60/);
	assert.match(K.signinScript(K.inventory()[0]), /apple@x\.io/);
	home("pin-me", "work@team.example", "acct-crew");
	await new Promise(r => setTimeout(r, 5));
	await S.startSignin("pinme", deps);
	const st = await S.signinStatus("pinme", { ...deps, check: undefined });
	assert.equal(st.check.ok, false); assert.equal(st.check.state, "wrongLogin");
	assert.match(st.check.reason, /signed in as work@team\.example, expected apple@x\.io/);
	assert.equal(pinned("pinme"), "apple@x.io", "the pin never moves to the new login");
});

test("the sign-in script's pin check: exit 3 on another email, 0 on the pinned one", async () => {
	const { execFileSync } = await import("node:child_process");
	const d = home("script", "apple@x.io", "acct-apple");
	const run = email => { const s = K.signinScript({ id: "s", provider: "codex", dir: d, email }).replace(/^.*?--device-auth; rc=\$\?;/, "rc=0;").replace(/sleep \d+/g, "true"); try { return execFileSync("sh", ["-c", s], { encoding: "utf8" }); } catch (e) { return e.stdout; } };
	assert.match(run("apple@x.io"), /Done\. This tab can close\./); assert.doesNotMatch(run("apple@x.io"), /failed/);
	assert.match(run("other@x.io"), /signed in as apple@x\.io, expected other@x\.io/);
	assert.match(run("other@x.io"), /Sign-in failed/);
});
