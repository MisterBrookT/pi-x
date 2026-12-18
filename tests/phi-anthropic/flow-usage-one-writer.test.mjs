// @area models @speed commit
// @passes-on-base flake fix (condition wait instead of a fixed window); same behaviour checked
// Audit 11-13 (bugs 1 and 5) and 4u 11-13: "one reader/one writer of the usage file", "Kaji = display only: reads,
// writes nothing to accounts-usage.json", "accountkit = data only ... never picks". A reading is the only proof an
// account has quota again, so exactly one always-running process takes readings: the hub service.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { phiState, seed } from "../helpers/phi-state.mjs";

const root = join(import.meta.dirname, "../..");
const home = mkdtempSync(join(tmpdir(), "phi-usage-one-"));
process.env.PHI_HOME = home;
const kit = await import("../../plugins/account/accounts.ts");
const { configProblem } = await import("../../plugins/core/config.ts");
const { startUsagePoll, usageFetch, readUsage } = await import("../../plugins/account/hub.ts");
const { pollAccountUsage } = await import("../../plugins/phi-anthropic/account-usage.ts");

const walk = (dir, out = []) => { for (const f of readdirSync(dir)) { if (f === "node_modules" || f === ".build") continue; const p = join(dir, f); if (statSync(p).isDirectory()) walk(p, out); else out.push(p); } return out; };
const sources = ["plugins", "apps", "state", "scripts"].filter(d => existsSync(join(root, d))).flatMap(d => walk(join(root, d))).filter(p => /\.(ts|mjs|py|swift|sh)$/.test(p) && !/\.test\.|\/Tests\/|test_/.test(p));

// brook 11-20: usage readings are phi.db kv "accounts-usage" (was accounts-usage.json).
test("accounts-usage has one writer, plugins/account; Kaji and the CLI write nothing to it", () => {
	const writers = sources.filter(p => { const s = readFileSync(p, "utf8"); return /write\("accounts-usage"|kvSet\("accounts-usage"|accounts-usage\.json["'][^\n]*(write_text|os\.replace|atomically)|def record_account_usage/.test(s); }).map(p => p.slice(root.length + 1));
	assert.deepEqual(writers, ["plugins/account/accounts.ts"]);
	// Kaji ships in the base repo, not in its npm files; checked when present (repo split 12-10).
	if (existsSync(join(root, "apps/kaji/Resources/quota.py"))) assert.doesNotMatch(readFileSync(join(root, "apps/kaji/Resources/quota.py"), "utf8"), /record_account_usage/);
});

test("only the hub service takes usage readings (account/hub.ts job): no session plugin polls", () => {
	const callers = sources.filter(p => /\b(pollAccountUsage|pollCodexUsage|refreshUsage)\(/.test(readFileSync(p, "utf8"))).map(p => p.slice(root.length + 1)).sort();
	// brook 11-27: /account (account-table.ts) refreshes stale readings on demand, as `accounts-cli usage` does.
	// brook 12-06: usage-recheck.ts reads once a limit's time passed with no newer reading (the hub poll had failed for days).
	// brook 12-19: signin.ts (hub only) reads one account once after a sign-in, to check the new login end to end.
	assert.deepEqual(callers, ["plugins/account/account-table.ts", "plugins/account/accounts-cli.ts", "plugins/account/accounts.ts", "plugins/account/hub.ts", "plugins/account/signin.ts", "plugins/account/usage-recheck.ts", "plugins/phi-anthropic/account-usage.ts", "plugins/phi-codex/usage.ts"]);
	for (const f of ["plugins/phi-anthropic/index.ts", "plugins/phi-codex/index.ts"]) assert.doesNotMatch(readFileSync(join(root, f), "utf8"), /setInterval|recordUsage/, f);
});

test("plugins/account is data only: nothing in it picks, orders or rests an account", () => {
	for (const gone of ["plan", "setActive", "coolDown", "attemptAccounts", "isQuota", "refreshAll", "mirrorUsageFile"]) assert.equal(kit[gone], undefined, gone);
	const src = readFileSync(join(root, "plugins/account/accounts.ts"), "utf8");
	assert.doesNotMatch(src, /route\.json|sticky/);
});

test("the hub's poll runs soon after start, then on its interval, one at a time, and stops", async () => {
	let runs = 0, open = 0, most = 0;
	const stop = startUsagePoll(() => {}, { firstMs: 5, everyMs: 10, read: async () => { runs++; most = Math.max(most, ++open); await new Promise(r => setTimeout(r, 35)); open--; } });
	// 2026-12-02 (PR #74, hosted macOS CI): a fixed 120 ms window saw 1 run on a slow runner; wait for the condition.
	for (const t0 = Date.now(); runs < 2 && Date.now() - t0 < 5000;) await new Promise(r => setTimeout(r, 5));
	stop();
	const at = runs;
	assert.ok(at >= 2, `runs ${at}`);
	assert.equal(most, 1, "never two polls at once");
	await new Promise(r => setTimeout(r, 60));
	assert.equal(runs, at, "stopped");
});

test("a reading replaces the account's record and clears what older code left (rest time, pointers); other accounts stay", () => {
	seed(home, "accounts-usage.json", { a: { left: 0, coolUntil: 9e12, checkedAt: 1 }, b: { left: 40, checkedAt: 2 }, _active: { id: "a" }, _active_codex: { id: "x" } });
	kit.recordUsage("a", { left: 70 });
	const u = phiState(home, "accounts-usage.json");
	assert.deepEqual(Object.keys(u).sort(), ["a", "b"]);
	assert.equal(u.a.left, 70); assert.equal(u.a.coolUntil, undefined); assert.ok(u.a.checkedAt > 2);
	assert.deepEqual(u.b, { left: 40, checkedAt: 2 });
});

// Audit bug 1: "a 0% account with an expired token may never be read again".
test("the poll renews an expired login to read it, at most once an hour per account; never a switched-off account", async () => {
	const dir = id => { const d = join(home, `claude-${id}`); mkdirSync(d, { recursive: true }); return d; };
	const login = (id, expiresAt) => writeFileSync(join(dir(id), ".credentials.json"), JSON.stringify({ claudeAiOauth: { accessToken: `stored-${id}`, expiresAt } }));
	writeFileSync(join(home, "config.json"), JSON.stringify({ accounts: [{ id: "fresh", label: "f", configDir: dir("fresh") }, { id: "old", label: "o", configDir: dir("old") }, { id: "off", label: "x", configDir: dir("off"), disabled: true }] }));
	seed(home, "accounts-usage.json", {});
	const t0 = Date.now();
	login("fresh", t0 + 10 * 3600_000); login("old", t0 - 1000); login("off", t0 - 1000);
	const renewed = [], asked = [];
	let now = t0;
	const deps = { now: () => now, minAgeMs: 0, renew: async d => { renewed.push(d); return "renewed-old"; }, fetch: async (_u, init) => { asked.push(init.headers.Authorization); return Response.json({ five_hour: { utilization: 10 }, seven_day: { utilization: 30 } }); } };
	await pollAccountUsage(new AbortController().signal, deps);
	assert.deepEqual(asked, ["Bearer stored-fresh", "Bearer renewed-old"]);
	assert.deepEqual(renewed, [dir("old")]);
	assert.equal(kit.usage().old.left, 70); assert.equal(kit.usage().off, undefined);
	const failing = { ...deps, renew: async d => { renewed.push(d); throw new Error("renewal failed"); } };
	now += 61 * 60_000; await pollAccountUsage(new AbortController().signal, failing);
	now += 5 * 60_000; const r = await pollAccountUsage(new AbortController().signal, failing);
	assert.equal(renewed.length, 2, "a failed renewal is not tried again within the hour");
	assert.deepEqual(r.map(x => [x.id, x.status]), [["fresh", "updated"], ["old", "failed"]]);
});

// Audit, lower: "bad accounts.json falls back to defaults and drops disabled flags".
// brook 11-20: the accounts list is in the one hand-edited ~/.phi/config.json. brook 12-06 (config PR 2, item 9): an
// unreadable config.json names the problem; this running process keeps the last good list, never the built-in ones.
test("a config.json that cannot be read is named, never the built-in accounts", () => {
	writeFileSync(join(home, "config.json"), JSON.stringify({ accounts: [{ id: "keep", label: "k", disabled: true }] }));
	assert.deepEqual(kit.inventory().map(a => a.id), ["keep"]);
	writeFileSync(join(home, "config.json"), '{"accounts": [{"id":"own","disabled":true},');
	assert.deepEqual(kit.inventory().map(a => a.id), ["keep"], "the last good list, not own");
	assert.match(configProblem(), /config\.json is not valid JSON/);
	rmSync(join(home, "config.json"));
});

// 11-13: after every session reloaded, no reading arrived any more. The hub service is plain Node: its fetch ignored
// https_proxy, and both providers answered a direct call with HTTP 403. Nothing was logged.
test("the hub's poll sends its requests through the proxy the environment names", async () => {
	const { createServer } = await import("node:http");
	const asked = [];
	const proxy = createServer((req, res) => { asked.push(req.url); res.end("{}"); });
	proxy.on("connect", (req, socket) => { asked.push(req.url); socket.end("HTTP/1.1 502 Bad Gateway\r\n\r\n"); });
	await new Promise(r => proxy.listen(0, "127.0.0.1", r));
	try {
		const at = `http://127.0.0.1:${proxy.address().port}`;
		await usageFetch({ https_proxy: at, http_proxy: at })("https://api.anthropic.com/api/oauth/usage").catch(() => {});
		assert.deepEqual(asked, ["api.anthropic.com:443"]);
		assert.equal(usageFetch({}), fetch, "no proxy named: plain fetch");
	} finally { proxy.closeAllConnections?.(); proxy.close(); }
});

test("a poll that fails says which account and why; a good one says nothing", async () => {
	writeFileSync(join(home, "config.json"), JSON.stringify({ accounts: [{ id: "p1", label: "p1", configDir: join(home, "p1") }] }));
	mkdirSync(join(home, "p1"), { recursive: true });
	writeFileSync(join(home, "p1", ".credentials.json"), JSON.stringify({ claudeAiOauth: { accessToken: "t", expiresAt: Date.now() + 3600_000 } }));
	seed(home, "accounts-usage.json", {});
	const signal = AbortSignal.timeout(5000);
	assert.equal(await readUsage(signal, async () => new Response("no", { status: 403 })), "p1: HTTP 403");
	assert.equal(await readUsage(signal, async () => Response.json({ five_hour: { utilization: 10 } })), "");
	assert.equal(kit.usage().p1.left, 90);
});
