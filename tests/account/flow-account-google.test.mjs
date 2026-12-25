// @area models @speed commit
// brook 2026-12-19: "/account (the terminal table) doesn't list the google-agy row; Settings > Accounts does. Make /account
// show it with its state and plan, and quota from `agy usage --output-format json` (Gemini 5-hour and weekly remaining, with
// reset times; stale shows as "—" plus its age)." A fake agy prints a real 12-19 `agy usage` answer.
import "./phi-host.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const T = mkdtempSync(join(tmpdir(), "acct-google-"));
process.env.HOME = T; process.env.PHI_HOME = T; process.env.PHI_HELM_SESSIONS = join(T, "helm");
const USAGE = JSON.stringify({ status: "SUCCESS", command: { name: "usage", data: { groups: [
	{ name: "Gemini Models", buckets: [
		{ id: "gemini-weekly", window: "weekly", remaining_fraction: 0.9959, reset_time: "2026-12-26T04:15:04Z" },
		{ id: "gemini-5h", window: "5h", remaining_fraction: 0.9837, reset_time: "2026-12-19T09:15:04Z" }] },
	{ name: "Claude and GPT models", buckets: [{ id: "3p-5h", window: "5h", remaining_fraction: 1 }] }] } } });
const bin = join(T, "bin"); mkdirSync(bin);
writeFileSync(join(T, "usage.json"), USAGE);
writeFileSync(join(bin, "agy"), `#!/bin/sh\necho "$@" >> '${join(T, "agy-calls")}'\n[ "$1" = usage ] && exec cat '${join(T, "usage.json")}'\n[ "$1" = login ] && [ -f '${join(T, "signed-out")}' ] && exit 1\nexit 0\n`); chmodSync(join(bin, "agy"), 0o700);
writeFileSync(join(bin, "security"), "#!/bin/sh\nexit 44\n"); chmodSync(join(bin, "security"), 0o700);
process.env.PATH = `${bin}:${process.env.PATH}`; process.env.PHI_AGY = join(bin, "agy");
// brook 12-21 (tools): agy keeps no ~/.gemini/antigravity-cli/antigravity-oauth-token here, yet `agy login --status` says
// signed in. That command is the one source of truth; no token file is made.
const cache = join(T, ".pi", "agent", "cache", "antigravity-acp"); mkdirSync(cache, { recursive: true });
writeFileSync(join(cache, "catalog.json"), JSON.stringify({ tier: { id: "g1-pro-tier", name: "Google AI Pro" } }));
writeFileSync(join(T, "config.json"), JSON.stringify({ accounts: [] }));

const G = await import("../../plugins/account/agy.ts");
const { accountReport, accountTable } = await import("../../plugins/account/account-table.ts");
const H = await import("../../plugins/account/hub.ts"), K = await import("../../plugins/account/accounts.ts");
const { accountRows } = await import("../../plugins/account/account-rows.ts");

test("agy usage: the Gemini group's 5h and weekly remaining with reset times", () => {
	const u = G.parseAgyUsage(USAGE, 1000);
	assert.deepEqual({ five: u.fiveHourLeft, fiveAt: u.fiveHourResetsAt, week: u.sevenDayLeft, weekAt: u.sevenDayResetsAt, left: u.left, at: u.checkedAt },
		{ five: 98.4, fiveAt: "2026-12-19T09:15:04Z", week: 99.6, weekAt: "2026-12-26T04:15:04Z", left: 98.4, at: 1000 });
	assert.equal(G.parseAgyUsage("not json"), undefined);
});

test("/account lists Google (agy) with its state, plan and Gemini quota read from agy usage", async () => {
	const out = await accountReport();
	const line = out.split("\n").find(l => l.startsWith("google-agy"));
	assert.ok(line, out);
	assert.match(line, /google-agy\s+google\s+Google AI Pro\s+ok\s+98%\s+\S+ \d+ \d\d:\d\d\s+100%/);
	const row = accountRows().find(r => r.id === "google-agy");
	assert.equal(row.plan, "Google AI Pro"); assert.equal(row.state, "ok"); assert.equal(row.left, 98.4); assert.equal(row.signIn, undefined);
});

test("an old agy reading shows '-' with its age, never as current", () => {
	const now = Date.now(), old = now - 9 * 86400_000;
	const out = accountTable([{ id: "google-agy", provider: "google", state: "ok", plan: "Google AI Pro", usage: { ...G.parseAgyUsage(USAGE, old) } }], now);
	const line = out.split("\n").find(l => l.startsWith("google-agy"));
	assert.match(line, /- \(9d old\)/); assert.doesNotMatch(line, /98%|100%/);
});

test("signed out: the row says so and carries Sign in; no agy usage call", async () => {
	writeFileSync(join(T, "signed-out"), ""); (await import("../../plugins/shared/phidb.ts")).kvDel("agy-login");
	assert.equal(accountRows().find(r => r.id === "google-agy").state, "unknown", "no answer saved yet: reading the row does not ask agy");
	K.agySignedIn(); // what the hub job and routing do: ask agy and save the answer
	const row = accountRows().find(r => r.id === "google-agy");
	assert.equal(row.state, "signedOut"); assert.ok(row.signIn);
	assert.match((await accountReport()).split("\n").find(l => l.startsWith("google-agy")), /signed out/);
});
