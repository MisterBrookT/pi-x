// @area models @speed commit
// brook 2026-12-19: "After a login, the account is tested end to end with one real call and a failure shows its reason."
// "acme-3: desk says its Claude login has expired but the row shows `stale` with no signIn ... Make an expired or refused
// login show ... signIn." "iPhone: brook sometimes only has his phone. Use device-code style logins ... GET
// /api/accounts/signin/<id> -> {running, url?, code?, tail} ... POST /api/accounts/signin/<id>/input {text} -> tmux
// send-keys ... then Enter (reject text over 4 KB or with newlines). Add both to relay."
import "./phi-host.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tmuxServer } from "../../plugins/shared/tmux-server.ts";
const T = mkdtempSync(join(tmpdir(), "signin-phone-"));
process.env.HOME = T; process.env.PHI_HOME = T; process.env.PHI_HELM_SESSIONS = join(T, "helm");
const bin = join(T, "bin"); mkdirSync(bin);
writeFileSync(join(bin, "security"), "#!/bin/sh\nexit 44\n"); chmodSync(join(bin, "security"), 0o700);
writeFileSync(join(bin, "agy"), "#!/bin/sh\n"); chmodSync(join(bin, "agy"), 0o700);
process.env.PATH = `${bin}:${process.env.PATH}`; process.env.PHI_AGY = join(bin, "agy");
const cx = join(T, "cx"); mkdirSync(cx); writeFileSync(join(cx, "auth.json"), "{}");
const cl = join(T, "cl"); mkdirSync(cl); writeFileSync(join(cl, ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: "a@b" } }));
writeFileSync(join(T, "config.json"), JSON.stringify({ accounts: [{ id: "cx", label: "Cx", provider: "codex", dir: cx }, { id: "cl", label: "Cl", configDir: cl }] }));
const K = await import("../../plugins/account/accounts.ts");
const H = await import("../../plugins/account/hub.ts");
const { accountRows } = await import("../../plugins/account/account-rows.ts");
const { checkFinished } = await import("../../plugins/account/signin.ts");
const { registerHubPlugin } = await import("../../plugins/shared/hub-plugin.ts");
const { relayAllowed } = await import("../../plugins/remote/transports/cloudflare/relay-agent.ts");

// What the logins print (captured 12-19 on this Mac: codex 0.163 --device-auth, claude auth login; agy from its --help text).
const CODEX = `Welcome to Codex [v0.163.0]
OpenAI's command-line coding agent
Follow these steps to sign in with ChatGPT using device code authorization:
1. Open this link in your browser and sign in to your account
   https://auth.openai.com/codex/device
2. Enter this one-time code (expires in 15 minutes)
   99XC-KFROE
Continue only if you started this login in Codex. If a website or another person gave you this code, cancel.
`;
const AGY = `Open the following URL in a browser to sign in:
https://accounts.google.com/o/oauth2/v2/auth?client_id=x.apps.googleusercontent.com&redirect_uri=https%3A%2F%2Fcodeassist.google.com%2Fauthcode&response_type=code
Paste the authorization code here: 4/0AeanS0aSECRETSECRETSECRETSECRETSECRETxyz
`;
const CLAUDE = `Opening browser to sign in…
If the browser didn't open, visit: https://claude.com/cai/oauth/authorize?code=true&client_id=9d1c&redirect_uri=https%3A%2F%2Fplatform.claude.com%2Foauth%2Fcode%2Fcallback
Paste code here if prompted > 
`;
/** A fake tmux: pane text per session, every call recorded. */
function fake(panes = {}) {
	const calls = [];
	const tmux = async args => {
		calls.push(args);
		const t = args[args.indexOf("-t") + 1]?.replace(/^=|:$/g, "");
		if (args.includes("has-session")) return { code: t in panes ? 0 : 1, out: "" };
		if (args.includes("new-session")) { panes[args[args.indexOf("-s") + 1]] = ""; return { code: 0, out: "" }; }
		if (args.includes("capture-pane") || args.includes("send-keys")) return t in panes ? { code: 0, out: panes[t] } : { code: 1, out: "" };
		return { code: 0, out: "" };
	};
	return { calls, panes, deps: { tmux, ensure: async () => {} } };
}
/** What the hub job does every 2 s (startLoginChecks), then the rows. */
const rowsAfterCheck = async deps => { await checkFinished(deps); return accountRows(); };
const get = (inst, p) => inst.route("GET", p, async () => ({}));
const post = (inst, p, b) => inst.route("POST", p, async () => b);

test("GET /api/accounts/signin/<id>: codex device text gives the URL and the one-time code; capture uses a pane target", async () => {
	const f = fake({ "signin-cx": CODEX }), inst = H.accountsHub(f.deps)({});
	const r = await get(inst, "/api/accounts/signin/cx");
	assert.equal(r.status, 200);
	assert.equal(r.body.running, true); assert.equal(r.body.done, false);
	assert.equal(r.body.url, "https://auth.openai.com/codex/device");
	assert.equal(r.body.code, "99XC-KFROE");
	assert.ok(r.body.tail.length <= 15 && r.body.tail.at(-1).startsWith("Continue only"));
	assert.deepEqual(f.calls[0], [...tmuxServer(), "capture-pane", "-p", "-J", "-t", "=signin-cx:"]);
});

test("agy no-browser and claude: the URL, no invented code, and a pasted secret is redacted from the tail", async () => {
	const f = fake({ "signin-google-agy": AGY, "signin-cl": CLAUDE }), inst = H.accountsHub(f.deps)({});
	const g = (await get(inst, "/api/accounts/signin/google-agy")).body;
	assert.match(g.url, /^https:\/\/accounts\.google\.com\/o\/oauth2\/v2\/auth\?client_id=/);
	assert.equal(g.code, undefined);
	assert.doesNotMatch(g.tail.join("\n"), /SECRETSECRET/);
	const c = (await get(inst, "/api/accounts/signin/cl")).body;
	assert.match(c.url, /^https:\/\/claude\.com\/cai\/oauth\/authorize\?/);
	assert.equal(c.code, undefined);
	assert.equal((await get(inst, "/api/accounts/signin/nobody")).status, 404);
	const none = (await get(H.accountsHub(fake().deps)({}), "/api/accounts/signin/cx")).body;
	assert.deepEqual({ running: none.running, tail: none.tail }, { running: false, tail: [] });
});

test("POST /api/accounts/signin/<id>/input types one literal line then Enter; long or multi-line text is refused", async () => {
	const f = fake({ "signin-google-agy": AGY }), inst = H.accountsHub(f.deps)({});
	const ok = await post(inst, "/api/accounts/signin/google-agy/input", { text: "4/0Ab-code; rm -rf ~" });
	assert.equal(ok.status, 200);
	assert.deepEqual(f.calls.slice(-2), [
		[...tmuxServer(), "send-keys", "-t", "=signin-google-agy:", "-l", "4/0Ab-code; rm -rf ~"],
		[...tmuxServer(), "send-keys", "-t", "=signin-google-agy:", "Enter"],
	]);
	const n = f.calls.length;
	assert.equal((await post(inst, "/api/accounts/signin/google-agy/input", { text: "a\nb" })).status, 400);
	assert.equal((await post(inst, "/api/accounts/signin/google-agy/input", { text: "x".repeat(4097) })).status, 400);
	assert.equal((await post(inst, "/api/accounts/signin/google-agy/input", {})).status, 400);
	assert.equal(f.calls.length, n, "nothing typed");
	assert.equal((await post(inst, "/api/accounts/signin/cx/input", { text: "x" })).status, 404, "no login running");
});

test("relay forwards the status and input routes", () => {
	registerHubPlugin("accounts", H.accountsHub(), H.relay);
	assert.ok(relayAllowed("/api/accounts/signin/cx", "GET"));
	assert.ok(relayAllowed("/api/accounts/signin/google-agy/input", "POST"));
	assert.ok(!relayAllowed("/api/accounts/signin/cx/input", "GET"));
	assert.ok(!relayAllowed("/api/accounts/signin/../x/input", "POST"));
});

test("after the login ends, one real call checks the account; a failure keeps Sign in and shows the reason; a pass clears it", async () => {
	let t = 1_000, answer = { ok: false, reason: "usage call answered HTTP 401" };
	const checked = [];
	const f = fake(), deps = { ...f.deps, now: () => t, check: async id => { checked.push(id); return answer; } };
	const inst = H.accountsHub(deps)({});
	await post(inst, "/api/accounts/signin", { id: "cx" });
	let row = (await rowsAfterCheck(deps)).find(r => r.id === "cx");
	assert.equal(row.problem, "sign-in not finished"); assert.ok(row.signIn); assert.deepEqual(checked, []);
	f.panes["signin-cx"] = CODEX + "\nDone. This tab can close.\n"; t = 2_000;
	const st = (await get(inst, "/api/accounts/signin/cx")).body;
	assert.equal(st.done, true);
	assert.deepEqual(checked, ["cx"], "the end of the login runs the check");
	assert.deepEqual(st.check, { at: 2_000, ok: false, reason: "usage call answered HTTP 401" });
	row = (await rowsAfterCheck(deps)).find(r => r.id === "cx");
	assert.deepEqual(row.check, { ok: false, at: 2_000, reason: "usage call answered HTTP 401" });
	assert.match(row.problem, /check failed: usage call answered HTTP 401/); assert.ok(row.signIn);
	assert.deepEqual(checked, ["cx"], "checked once per login");
	// A new login; the session is gone this time (closed): the hub job checks it.
	delete f.panes["signin-cx"]; t = 3_000; answer = { ok: true };
	await post(inst, "/api/accounts/signin", { id: "cx" });
	delete f.panes["signin-cx"]; t = 4_000;
	await rowsAfterCheck(deps); await new Promise(r => setTimeout(r, 10));
	row = (await rowsAfterCheck(deps)).find(r => r.id === "cx");
	assert.deepEqual(row.check, { ok: true, at: 4_000 });
	assert.equal(row.problem, undefined); assert.equal(row.signIn, undefined);
});

test("acme-3 (12-19): a login the usage poll could not read for a login reason shows signed out, the reason, and Sign in", async () => {
	const now = Date.now();
	K.recordUsage("cl", { left: 55 });
	let row = accountRows().find(r => r.id === "cl");
	assert.equal(row.signIn, undefined);
	const { notePoll } = await import("../../plugins/account/signin.ts");
	notePoll([{ id: "cl", status: "failed", error: "login expired" }], now + 60_000);
	row = accountRows(now + 120_000).find(r => r.id === "cl");
	assert.equal(row.state, "signedOut"); assert.ok(row.signIn);
	// brook 12-19 (phone shot "login expired 2026-12-18 17:25 (login expired)"): the reason is not repeated.
	assert.match(row.problem, /^login expired \d{4}-\d\d-\d\d \d\d:\d\d$/);
	notePoll([{ id: "cl", status: "failed", error: "HTTP 401 invalid_grant" }], now + 90_000);
	assert.match(accountRows(now + 120_000).find(r => r.id === "cl").problem, /^login expired .* \(HTTP 401 invalid_grant\)$/);
	// A network failure is no login failure; a good reading clears it.
	notePoll([{ id: "cl", status: "failed", error: "fetch failed" }, { id: "cx", status: "failed", error: "fetch failed" }], now + 180_000);
	assert.equal(accountRows(now + 200_000).find(r => r.id === "cx").problem, undefined);
	notePoll([{ id: "cl", status: "updated" }]); K.recordUsage("cl", { left: 50 });
	row = accountRows().find(r => r.id === "cl");
	assert.notEqual(row.state, "signedOut"); assert.equal(row.signIn, undefined);
});

test("a refused login (route event) says so with its date; an ended credential says login ended <date>", async () => {
	const { appendEvent } = await import("../../plugins/account/route-log.ts");
	const at = Date.UTC(2026, 11, 18, 18, 0);
	appendEvent(T, { model: "m", account: "cx", kind: "auth", scope: "account", at, until: at + 60_000 });
	const row = accountRows(at + 120_000).find(r => r.id === "cx");
	assert.equal(row.state, "signedOut"); assert.equal(row.problem, "login refused 2026-12-18 18:00"); assert.ok(row.signIn);
});

// brook 12-19 (crew showed "login refused 06:32" as signed out after a sign-in at 14:57 that read 99% fine): "a
// successful sign-in check, or a good usage read, must clear the old problem and state."
test("an old refused login is cleared by a later good usage reading", async () => {
	const { appendEvent } = await import("../../plugins/account/route-log.ts");
	const at = Date.now() - 3600_000;
	appendEvent(T, { model: "m", account: "cx", kind: "auth", scope: "account", at, until: at + 60_000 });
	assert.equal(accountRows().find(r => r.id === "cx").state, "signedOut");
	K.recordUsage("cx", { left: 99 });
	const row = accountRows().find(r => r.id === "cx");
	assert.notEqual(row.state, "signedOut"); assert.equal(row.problem, undefined); assert.equal(row.signIn, undefined);
});

// brook 12-19 (signin-apple and signin-crew stayed open): "close the session when the login command exits (success or
// failure; on failure keep it about a minute so the error can be read)."
test("the sign-in session ends with its login: at once on success, after a minute on failure", async () => {
	const { execFileSync } = await import("node:child_process");
	const run = (login) => { const s = K.signinScript({ provider: "codex", dir: cx }).replace(/^.*?codex login --device-auth/, login); const t0 = Date.now(); const out = execFileSync("sh", ["-c", s.replace(/sleep (\d+)/g, "echo SLEEP$1")], { encoding: "utf8" }); return { out, ms: Date.now() - t0 }; };
	const ok = run("true");
	assert.match(ok.out, /Done\. This tab can close\.\nSLEEP2\n$/);
	const bad = run("false");
	assert.match(bad.out, /Sign-in failed \(exit 1\)\. Done\. This tab can close\.\nSLEEP60\n$/);
	assert.doesNotMatch(K.signinScript({ provider: "codex", dir: cx }), /; read$/, "no read keeps the session open");
});
