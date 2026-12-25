// @area models @speed commit
// brook 2026-12-19: "Account sign-in: a hub route POST /api/accounts/signin {id} ... creates or reuses tmux session
// signin-<id> (cwd home) running the official login ... returns {attach: 'tmux -L phi-hub attach -t =signin-<id>'}.
// Add it to the relay rule. The row's signIn becomes a shell line that asks the hub then attaches." (phi#87: the hub
// owns Phi's tmux server, socket phi-hub; nobody else starts it, a terminal only attaches.)
import "./phi-host.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tmuxServer } from "../../plugins/shared/tmux-server.ts";
const T = mkdtempSync(join(tmpdir(), "signin-hub-"));
process.env.HOME = T; process.env.PHI_HOME = T; process.env.PHI_HELM_SESSIONS = join(T, "helm");
const bin = join(T, "bin"); mkdirSync(bin);
writeFileSync(join(bin, "security"), "#!/bin/sh\nexit 44\n"); chmodSync(join(bin, "security"), 0o700);
writeFileSync(join(bin, "agy"), "#!/bin/sh\n"); chmodSync(join(bin, "agy"), 0o700);
process.env.PATH = `${bin}:${process.env.PATH}`; process.env.PHI_AGY = join(bin, "agy");
const cx = join(T, "codex it's"); mkdirSync(cx);
writeFileSync(join(T, "config.json"), JSON.stringify({ accounts: [{ id: "cx", label: "Cx", provider: "codex", dir: cx }, { id: "cl", label: "Cl", configDir: join(T, "claude-cl") }] }));
const K = await import("../../plugins/account/accounts.ts");
const H = await import("../../plugins/account/hub.ts");
const { accountRows } = await import("../../plugins/account/account-rows.ts");
const { registerHubPlugin } = await import("../../plugins/shared/hub-plugin.ts");
const { relayAllowed } = await import("../../plugins/remote/transports/cloudflare/relay-agent.ts");

/** A fake tmux: records each call; has-session answers from `live`. */
function fakeTmux(live = new Set()) {
	const calls = [], ensured = [];
	const tmux = async args => { calls.push(args); if (args.includes("has-session")) return { code: live.has(args.at(-1).slice(1)) ? 0 : 1, out: "" }; if (args.includes("new-session")) live.add(args[args.indexOf("-s") + 1]); return { code: 0, out: "" }; };
	return { calls, ensured, deps: { tmux, ensure: async s => { ensured.push(s); } } };
}

test("POST /api/accounts/signin creates signin-<id> on phi-hub, detached, in home, running the official login", async () => {
	const f = fakeTmux(), inst = H.accountsHub(f.deps)({});
	const r = await inst.route("POST", "/api/accounts/signin", async () => ({ id: "cx" }));
	assert.equal(r.status, 200);
	assert.deepEqual(r.body, { attach: `tmux ${tmuxServer().join(" ")} attach -t =signin-cx`, session: "signin-cx", created: true });
	assert.deepEqual(f.ensured, ["phi-hub"], "the hub ensures its own server first");
	const create = f.calls.find(a => a.includes("new-session"));
	assert.deepEqual(create.slice(0, 9), [...tmuxServer(), "-f", "/dev/null", "new-session", "-d", "-s", "signin-cx", "-c"]);
	assert.equal(create[9], T);
	assert.equal(create[10], K.signinScript({ provider: "codex", dir: cx })); assert.ok(create[10].startsWith(`${K.loginCommand({ provider: "codex", dir: cx })} --device-auth; rc=$?;`));
	// A second click reuses the running session (no second new-session).
	const again = await inst.route("POST", "/api/accounts/signin", async () => ({ id: "cx" }));
	assert.equal(again.body.created, false);
	assert.equal(f.calls.filter(a => a.includes("new-session")).length, 1);
});

test("signin: claude and google rows; unknown id is 404, no tmux call", async () => {
	const f = fakeTmux(), inst = H.accountsHub(f.deps)({});
	await inst.route("POST", "/api/accounts/signin", async () => ({ id: "cl" }));
	await inst.route("POST", "/api/accounts/signin", async () => ({ id: "google-agy" }));
	const made = f.calls.filter(a => a.includes("new-session")).map(a => a.at(-1));
	assert.match(made[0], /^CLAUDE_CONFIG_DIR=\S+claude-cl claude auth login; rc=/);
	assert.match(made[1], /agy login --no-browser; rc=/);
	const n = f.calls.length;
	assert.equal((await inst.route("POST", "/api/accounts/signin", async () => ({ id: "nope; rm -rf /" }))).status, 404);
	assert.equal(f.calls.length, n);
});

test("row signIn asks the hub, then only attaches; never creates a session itself", () => {
	const row = accountRows().find(r => r.id === "cx");
	const s = row.signIn;
	assert.doesNotMatch(s, /new-session/);
	assert.match(s, /^sh -c '/, "runs under sh: the hub terminal's login shell may be fish");
	assert.ok(s.includes("/api/accounts/signin"), s);
	assert.ok(s.includes("${PHI_REMOTE_PORT:-8787}"), s);
	assert.ok(s.includes(`exec tmux ${tmuxServer().join(" ")} attach -t =signin-cx`), s);
	assert.ok(s.includes(`{"id":"cx"}`), s);
	assert.equal(s, K.signInCommand({ id: "cx" }));
});

test("relay forwards the sign-in route", () => {
	registerHubPlugin("accounts", H.accountsHub(), H.relay);
	assert.ok(relayAllowed("/api/accounts/signin", "POST"));
	assert.ok(!relayAllowed("/api/accounts/signin", "GET"));
});
