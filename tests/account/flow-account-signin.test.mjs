// @area models @speed commit
// brook 12-18: "Accounts shows Sign in on a signed-out, failed or expired account. It opens a visible terminal tab, on the
// hub-owned tmux, running the official login command". Each /api/accounts row needing a login carries `signIn` (one shell
// command); Google (agy) is a row of its own; /account shows the same login commands.
import "./phi-host.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join } from "node:path";
import { tmuxServer } from "../../plugins/shared/tmux-server.ts";
const T = mkdtempSync(join(tmpdir(), "signin-"));
process.env.HOME = T; process.env.PHI_HOME = T; process.env.PHI_HELM_SESSIONS = join(T, "helm");
const bin = join(T, "bin"); mkdirSync(bin);
// No keychain on this machine for the test: every lookup is "not found".
writeFileSync(join(bin, "security"), "#!/bin/sh\nexit 44\n"); chmodSync(join(bin, "security"), 0o700);
writeFileSync(join(bin, "agy"), `#!/bin/sh\n[ "$1" = login ] && [ -f '${join(T, "agy-in")}' ]\n`); chmodSync(join(bin, "agy"), 0o700);
process.env.PATH = `${bin}:${process.env.PATH}`; process.env.PHI_AGY = join(bin, "agy");
const K = await import("../../plugins/account/accounts.ts");
await import("../../plugins/account/hub.ts"); // binds phi's store
const { accountRows } = await import("../../plugins/account/account-rows.ts");
const { accountTable } = await import("../../plugins/account/account-table.ts");
const { appendEvent } = await import("../../plugins/account/route-log.ts");

const dir = (n, files = {}) => { const d = join(T, n); mkdirSync(d, { recursive: true }); for (const [f, v] of Object.entries(files)) writeFileSync(join(d, f), v); return d; };
const codexOut = dir("codex out"), claudeOut = dir("claude-out"), claudeEnded = dir("claude-ended", { ".credentials.json": JSON.stringify({ claudeAiOauth: { loginEnded: true } }) });
const codexOk = dir("codex-ok", { "auth.json": "{}" }), codexAuth = dir("codex-auth", { "auth.json": "{}" }), codexEv = dir("codex-ev", { "auth.json": "{}" });
writeFileSync(join(T, "config.json"), JSON.stringify({ accounts: [
	{ id: "cx", label: "Cx", provider: "codex", dir: codexOut },
	{ id: "cl", label: "Cl", configDir: claudeOut },
	{ id: "ended", label: "Ended", configDir: claudeEnded },
	{ id: "ok", label: "Ok", provider: "codex", dir: codexOk },
	{ id: "denied", label: "Denied", provider: "codex", dir: codexAuth },
	{ id: "ev", label: "Ev", provider: "codex", dir: codexEv },
] }));
K.noteOutcome("denied", 401, "unauthorized");
appendEvent(T, { model: "gpt-5", account: "ev", kind: "auth", scope: "account", at: Date.now(), until: Date.now() + 60_000 });
const byId = () => Object.fromEntries(accountRows().map(r => [r.id, r]));

test("signed-out codex and claude rows carry a sign-in line (phi#87: the hub creates the session, the tab attaches)", () => {
	const r = byId();
	assert.equal(r.cx.signIn, K.signInCommand({ id: "cx" }));
	assert.ok(r.cx.signIn.includes(`exec tmux ${tmuxServer().join(" ")} attach -t =signin-cx`), r.cx.signIn);
	assert.match(r.cl.signIn, /=signin-cl/);
	assert.match(K.signinScript({ provider: "codex", dir: codexOut }), new RegExp(`^CODEX_HOME='${codexOut.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}' codex login --device-auth; rc=\\$\\?;`));
	assert.match(K.signinScript({ configDir: claudeOut }), new RegExp(`CLAUDE_CONFIG_DIR=${claudeOut.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")} claude auth login`));
	assert.equal(K.loginCommand({ provider: "codex", dir: codexOut }), `CODEX_HOME='${codexOut}' codex login`);
	// brook 12-19 (codex guard): never the shared ~/.codex; an account with no dir signs in to ~/.codex-<id>.
	assert.match(K.loginCommand({ id: "x", provider: "codex" }), /^CODEX_HOME=\S+\/\.codex-x codex login$/);
	assert.equal(K.loginCommand({}), "claude auth login");
});

test("an ended claude login and an auth-failed account get signIn; an ok one has none", () => {
	const r = byId();
	assert.match(r.ended.signIn, /=signin-ended/);
	assert.match(r.denied.signIn, /=signin-denied/);
	assert.match(r.ev.signIn, /=signin-ev/);
	assert.equal(r.ok.signIn, undefined);
});

test("google row: signed out while `agy login --status` says so, ok once it says signed in; routing never sees it", () => {
	assert.equal(K.agySignedIn(), false); // the hub job asks agy and saves the answer; the row only reads it
	let g = byId()["google-agy"];
	assert.deepEqual({ ...g, signIn: undefined }, { id: "google-agy", label: "Google (Antigravity)", provider: "google", state: "signedOut", signIn: undefined });
	assert.match(g.signIn, /=signin-google-agy/);
	assert.match(K.signinScript({ provider: "google" }), /agy login --no-browser; rc=/);
	assert.ok(!K.inventory().some(a => a.id === "google-agy"));
	writeFileSync(join(T, "agy-in"), ""); K.noteAgyLogin(true); // what the sign-in check stores after `agy login --status` passes
	g = byId()["google-agy"];
	assert.equal(g.state, "ok"); assert.equal(g.signIn, undefined); assert.equal(g.left, undefined);
});

test("/account shows the same login command as the button", () => {
	const out = accountTable([{ id: "cx", provider: "codex", state: "signedOut", dir: codexOut, usage: {} }]);
	assert.ok(out.includes(`Sign in cx: ${K.loginCommand({ provider: "codex", dir: codexOut })}`), out);
});
