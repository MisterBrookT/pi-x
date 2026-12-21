// @area models @speed pr
// brook 2026-11-27: "/account slash command ...: one table of every managed account (Claude + Codex): account, state
// (ok / signed out; disabled ones are not listed), 5h % left and reset, 7d % left and reset ..., and login end date (refreshTokenExpiresAt)
// with days left. Plain, footer-like text: no decorative dots/glyphs, no emoji. For a signed-out account print the exact
// sign-in command: `CLAUDE_CONFIG_DIR=<dir> claude auth login`."
import "./phi-host.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { accountTable } from "../../plugins/account/account-table.ts";
import { leftFromUsage, leftFromCodexUsage } from "../../plugins/account/accounts.ts";

const now = Date.parse("2026-11-27T10:00:00Z");
const day = 86400_000;

test("usage readings keep % left per window", () => {
	const u = leftFromUsage({ five_hour: { utilization: 30, resets_at: "x" }, seven_day: { utilization: 80, resets_at: "y" } });
	assert.equal(u.fiveHourLeft, 70); assert.equal(u.sevenDayLeft, 20); assert.equal(u.left, 20);
	const c = leftFromCodexUsage({ rate_limit: { primary_window: { used_percent: 10, reset_at: 1 }, secondary_window: { used_percent: 60, reset_at: 2 } } });
	assert.equal(c.fiveHourLeft, 90); assert.equal(c.sevenDayLeft, 40);
	assert.equal(c.fiveHourResetsAt, new Date(1000).toISOString());
});

test("the table lists every account, plain text, with sign-in commands for signed-out ones", () => {
	const text = accountTable([
		{ id: "work", provider: "claude", state: "ok", configDir: "/Users/b/.claude-work", usage: { fiveHourLeft: 72, fiveHourResetsAt: "2026-11-27T12:30:00Z", sevenDayLeft: 41, sevenDayResetsAt: "2026-11-30T08:00:00Z" }, loginEndsAt: now + 14 * day + 3600_000 },
		{ id: "acme-me", provider: "claude", state: "signedOut", configDir: "/Users/b/.claude-acme-me", usage: {} },
		{ id: "own", provider: "claude", state: "ok", usage: { fiveHourLeft: 100 } },
		{ id: "cx", provider: "codex", state: "disabled", usage: { sevenDayLeft: 5 } },
		{ id: "old", provider: "claude", state: "disabled", usage: {}, loginEndsAt: now - 6 * day },
	], now, "UTC");
	const lines = text.split("\n");
	assert.match(lines[0], /^account\s+kind\s+plan\s+state\s+5h left\s+5h reset\s+7d left\s+7d reset\s+login ends$/);
	assert.match(text, /^work\s+claude\s+-\s+ok\s+72%\s+Nov 27 12:30\s+41%\s+Nov 30 08:00\s+Dec 11 \(14d\)$/m);
	assert.match(text, /^acme-me\s+claude\s+-\s+signed out\s+-\s+-\s+-\s+-\s+-$/m);
	assert.ok(!/^(old|cx)\s/m.test(text), "disabled accounts are not listed");
	assert.ok(text.includes("Sign in acme-me: CLAUDE_CONFIG_DIR=/Users/b/.claude-acme-me claude auth login"), text);
	assert.ok(!text.includes("Sign in work"));
	assert.ok(!/[^\x20-\x7e\n]/.test(text), "plain ASCII: no glyphs, dots or emoji");
});

// brook 11-27: "remove disabled accounts" and "the id, better just use the email". A row is named by its login's email
// (Claude: .claude.json oauthAccount; Codex: the id token), falling back to the id; switched-off accounts are not listed.
test("rows are named by email; disabled accounts are left out", () => {
	const text = accountTable([
		{ id: "acme-3", email: "work2@example.com", provider: "claude", state: "ok", usage: { fiveHourLeft: 81 } },
		{ id: "apple", email: "x@relay.example", provider: "codex", state: "ok", usage: {} },
		{ id: "noemail", provider: "codex", state: "ok", usage: {} },
		{ id: "gone", email: "gone@x.io", provider: "claude", state: "disabled", usage: {} },
		{ id: "out", email: "out@x.io", provider: "claude", state: "signedOut", configDir: "/Users/b/.claude-out", usage: {} },
	], now, "UTC");
	const lines = text.split("\n");
	assert.match(lines[0], /^account\s+kind\s+plan\s+state/);
	assert.match(text, /^work2@example\.com\s+claude\s+-\s+ok\s+81%/m);
	assert.match(text, /^x@relay\.example\s+codex\s+-\s+ok/m);
	assert.match(text, /^noemail\s+codex\s+-\s+ok/m);
	assert.ok(!text.includes("gone"), text);
	assert.ok(!/disabled/.test(text), text);
	assert.ok(text.includes("Sign in out@x.io: CLAUDE_CONFIG_DIR=/Users/b/.claude-out claude auth login"), text);
});

test("the default login's sign-in command needs no config dir; columns line up", () => {
	const text = accountTable([{ id: "own", provider: "claude", state: "signedOut", usage: {} }, { id: "a-long-id", provider: "claude", state: "ok", usage: {} }], now, "UTC");
	assert.ok(text.includes("Sign in own: claude auth login"), text);
	const [h, r1, r2] = text.split("\n");
	assert.equal(h.indexOf("kind"), r1.indexOf("claude")); assert.equal(r1.indexOf("claude"), r2.indexOf("claude"));
});

// The command shows cached data immediately, then replaces it with a refreshed display-only result.
test("the account command returns cached table before the slow refresh and sends its update later", async () => {
	const { mkdtempSync } = await import("node:fs"), { tmpdir } = await import("node:os"), { join } = await import("node:path");
	process.env.PHI_HOME = mkdtempSync(join(tmpdir(), "account-cmd-background-"));
	const { default: account } = await import("../../plugins/account/index.ts");
	const commands = {}, sent = [];
	let release;
	const refresh = () => new Promise(resolve => { release = () => resolve("updated account table"); });
	account({ on() {}, events: { on() {} }, registerMessageRenderer() {}, registerVirtualModel() {}, registerCommand: (n, c) => commands[n] = c, sendMessage: m => sent.push(m) }, { refresh });
	try {
		const returned = commands.account.handler("", {});
		assert.ok(returned && typeof returned.then === "function", "the command handler returns after scheduling refresh");
		await returned;
		assert.equal(sent.length, 1, "the cached table is sent before refresh completes");
		assert.match(sent[0].content, /^account\s+kind\s+plan\s+state/);
		assert.match(sent[0].content, /Checking accounts…/);
		assert.equal(sent.length, 1);
		await Promise.resolve();
		release();
		await new Promise(resolve => setImmediate(resolve));
		assert.equal(sent.length, 2, "the refreshed display is sent later");
		assert.equal(sent[1].content, "updated account table");
		assert.equal(sent[1].display, true);
		assert.equal(sent[1].customType, "phi-account");
	} finally {
		release?.();
	}
});

// brook 11-27: /account runs on the Mac and from the phone (phone slash commands run Mac commands); its table is
// shown to brook, never sent to the model.
test("the account plugin registers /account; its message never reaches the model", async () => {
	const { mkdtempSync } = await import("node:fs"), { tmpdir } = await import("node:os"), { join } = await import("node:path");
	process.env.PHI_HOME = mkdtempSync(join(tmpdir(), "account-cmd-"));
	const { default: account } = await import("../../plugins/account/index.ts");
	const commands = {}, sent = [], hooks = {};
	account({ on: (n, f) => (hooks[n] ??= []).push(f), events: { on() {} }, registerMessageRenderer() {}, registerVirtualModel() {}, registerCommand: (n, c) => commands[n] = c, sendMessage: m => sent.push(m) }, { refresh: async () => "updated account table" });
	assert.ok(commands.account, "/account registered");
	await commands.account.handler("", {});
	assert.equal(sent[0].customType, "phi-account");
	assert.match(sent[0].content, /^account\s+kind\s+plan\s+state/);
	const out = hooks.context.map(f => f({ messages: [{ role: "user" }, sent[0]] })).find(Boolean);
	assert.deepEqual(out.messages, [{ role: "user" }]);
});
