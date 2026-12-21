// @area models @speed commit
// brook 2026-12-19: "Plan column in /account and in each /api/accounts row (`plan` field, plain words). Claude: from the
// stored credential (claudeAiOauth.subscriptionType / rateLimitTier): Pro, Max 5x, Max 20x. Codex: from the id token's
// chatgpt_plan_type in plain words (self_serve_business_prolite -> Business, plus -> Plus)." and "Stale readings never look
// fresh: crew shows '5h left 100%, resets Dec 7 02:42', a 12-day-old reading. Any quota reading older than its window
// (5h, 7d) shows '-' plus its age (e.g. '- (12d old)') in /account, and the row says so (`stale: true` with the age)."
import "./phi-host.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { seed } from "../helpers/phi-state.mjs";
const T = mkdtempSync(join(tmpdir(), "plan-"));
process.env.HOME = T; process.env.PHI_HOME = T; process.env.PHI_AGY = ""; process.env.PHI_HELM_SESSIONS = join(T, "helm");
const bin = join(T, "bin"); mkdirSync(bin);
writeFileSync(join(bin, "security"), "#!/bin/sh\nexit 44\n"); chmodSync(join(bin, "security"), 0o700);
process.env.PATH = `${bin}:${process.env.PATH}`;
const K = await import("../../plugins/account/accounts.ts");
const { accountTable } = await import("../../plugins/account/account-table.ts");

const dir = (n, files) => { const d = join(T, n); mkdirSync(d, { recursive: true }); for (const [f, v] of Object.entries(files)) writeFileSync(join(d, f), v); return d; };
const jwt = c => `h.${Buffer.from(JSON.stringify(c)).toString("base64url")}.s`;
const codex = plan => ({ "auth.json": JSON.stringify({ tokens: { id_token: jwt({ email: "x@y.z", "https://api.openai.com/auth": { chatgpt_plan_type: plan } }) } }) });
const claude = (sub, tier) => ({ ".credentials.json": JSON.stringify({ claudeAiOauth: { accessToken: "a", refreshToken: "r", expiresAt: 9e12, subscriptionType: sub, rateLimitTier: tier } }) });
writeFileSync(join(T, "config.json"), JSON.stringify({ accounts: [
	{ id: "max5", label: "m5", configDir: dir("c1", claude("team", "default_claude_max_5x")) },
	{ id: "max20", label: "m20", configDir: dir("c2", claude("max", "default_claude_max_20x")) },
	{ id: "pro", label: "p", configDir: dir("c3", claude("pro", "default_claude_ai")) },
	{ id: "crew", label: "d", provider: "codex", dir: dir("x1", codex("self_serve_business_prolite")) },
	{ id: "apple", label: "a", provider: "codex", dir: dir("x2", codex("plus")) },
] }));
const day = 86400_000;

test("each account names its plan in plain words, on the row and in /account", () => {
	const by = Object.fromEntries(K.inventory().map(a => [a.id, K.planOf(a)]));
	assert.deepEqual(by, { max5: "Max 5x", max20: "Max 20x", pro: "Pro", crew: "Business", apple: "Plus" });
	const rows = Object.fromEntries(K.rows().map(r => [r.id, r.plan]));
	assert.equal(rows.crew, "Business"); assert.equal(rows.max5, "Max 5x");
	const text = accountTable([{ id: "crew", provider: "codex", state: "ok", plan: "Business", usage: {} }], Date.now(), "UTC");
	assert.match(text.split("\n")[0], /\bplan\b/); assert.match(text, /^crew\s+codex\s+Business\s+ok/m);
});

test("a 12-day-old reading is shown as '-' with its age, never as current numbers", () => {
	const now = Date.now(), old = now - 12 * day;
	seed(T, "accounts-usage.json", { crew: { left: 100, fiveHourLeft: 100, fiveHourResetsAt: new Date(old + 3600_000).toISOString(), sevenDayLeft: 100, sevenDayResetsAt: new Date(old + 2 * day).toISOString(), resetsAt: new Date(old + 3600_000).toISOString(), checkedAt: old } });
	const r = K.rows(now).find(x => x.id === "crew");
	assert.equal(r.stale, true); assert.equal(r.staleAge, "12d");
	assert.equal(r.left, undefined); assert.equal(r.resetsAt, undefined);
	const u = K.usage().crew;
	const text = accountTable([{ id: "crew", provider: "codex", state: "ok", usage: u }], now, "UTC");
	const line = text.split("\n").find(l => l.startsWith("crew"));
	assert.ok(!line.includes("100%"), line);
	assert.match(line, /- \(12d old\)\s+-\s+- \(12d old\)\s+-/);
});

test("a 2-day-old reading: its 5h window is past, its 7d window still stands", () => {
	const now = Date.now(), at = now - 2 * day;
	const text = accountTable([{ id: "a", provider: "codex", state: "ok", usage: { fiveHourLeft: 80, sevenDayLeft: 40, checkedAt: at } }], now, "UTC");
	const line = text.split("\n").find(l => l.startsWith("a "));
	assert.match(line, /- \(2d old\)/); assert.match(line, /40%/); assert.ok(!line.includes("80%"));
});
