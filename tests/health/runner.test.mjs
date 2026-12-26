// @area health @speed commit
// @passes-on-base brook 12-06 nightly item text test: the runner passes the text through; the failing-first check is tests/scripts/culprit.test.mjs
// brook 2026-12-05 (4u alerts B v2, approved): "ONE health runner (source "health"): plugins/health becomes it. Merge phi
// health, phi nightly (scripts/nightly.mjs writes its result; the runner reads it) and 4u's self-reports (model step
// streak, account-alert.ts) into a small list of checks: account logins, source reads (incl. Feishu chat-list timeouts),
// 4u model step, nightly tests, pi bump breaking tests. Each check gives ok | fail(detail). Fail -> upsert one item
// key=check id (count+1, last_seen, newest detail); ok -> auto-close it with "passed <time>". Delete Mac load."
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const owners = () => ({ lead: "main", repos: { phi: "app", "pi-x": "ext" }, checks: { memory: "ops", nightly: "app" }, skip: [], atOnce: 1 });
const tmp = () => mkdtempSync(join(tmpdir(), "health-run-"));
const db = await import("../../plugins/foryou/db.ts");
const { applyResults, runChecks, CHECKS, checkSources, checkModel, checkNightly, checkPiBump, checkRelease, HEALTH } = await import("../../plugins/health/runner.ts");

test("health alerts never change the 4u list", async () => {
	const dir = tmp(), old = db.insertItem({ title: "old health notice", source: HEALTH, sourceKey: "health:sources" }, dir, { kind: "direct-prompt" });
	await applyResults([{ id: "sources", fail: "no good read" }, { id: "4u-model", fail: "model failed" }], async () => assert.fail("unowned alerts are not delivered"), owners);
	assert.deepEqual(db.openItems(dir).map(i => i.id), [old.id]);
	assert.equal(db.getItem(old.id, dir).title, "old health notice");
	db.closeDb(dir);
});

// brook 12-06 (config PR 2): + config, a config.json that breaks the schema while Phi runs.
test("the checks are the small agreed list, Mac load is not one of them", () => {
	assert.deepEqual(CHECKS.map(c => c.id), ["config", "sources", "4u-model", "4u-daemon", "msgsync", "lost-messages", "old-versions", "nightly", "pi-bump", "memory", "disk", "release", "release-checks"]);
	assert.ok(!existsSync(new URL("../../plugins/health/load-watch.ts", import.meta.url)), "load-watch is gone");
	assert.ok(!existsSync(new URL("../../plugins/foryou/account-alert.ts", import.meta.url)), "account-alert folded into the runner");
});

// brook 2026-12-25 (OVER-TESTS.md): "Health check accounts: stop sending an alert for a signed-out account. /account still shows it."
test("a signed-out account is no alert, whoever owns the check; /account shows it until it is signed in again", async t => {
	const home = tmp(), dir = join(home, "codex-demo"), file = join(dir, "auth.json"), was = { PHI_HOME: process.env.PHI_HOME, PHI_AGY: process.env.PHI_AGY };
	t.after(() => { for (const [k, v] of Object.entries(was)) if (v === undefined) delete process.env[k]; else process.env[k] = v; });
	process.env.PHI_HOME = home; process.env.PHI_AGY = "";
	mkdirSync(dir); writeFileSync(file, "{}"); writeFileSync(join(home, "config.json"), JSON.stringify({ accounts: [{ id: "demo", label: "Demo", provider: "codex", dir }] }));
	const { bindAccountHost } = await import("../../plugins/account/store.ts"), { phiStore } = await import("../../plugins/account/phi-host.ts"); bindAccountHost(phiStore());
	const { inventory, markDead } = await import("../../plugins/account/accounts.ts"), { accountTable, tableRows } = await import("../../plugins/account/account-table.ts");
	const table = () => accountTable(tableRows());
	assert.match(table(), /^demo\s+codex\s+-\s+ok/m);
	markDead(inventory()[0]);
	const quick = CHECKS.filter(c => ["config", "accounts"].includes(c.id)), sent = [];
	await applyResults(await runChecks(quick), async r => { if (!r.fixed) sent.push(r); }, () => ({ ...owners(), checks: { accounts: "ops", config: "ops" } }));
	assert.deepEqual(sent, []);
	assert.match(table(), /^demo\s+codex\s+-\s+signed out/m); assert.match(table(), /^Sign in demo: CODEX_HOME=\S+codex-demo codex login/m);
	utimesSync(file, 1, 1); // a new login writes the file
	assert.match(table(), /^demo\s+codex\s+-\s+ok/m);
});

test("sources: a source with no good read for over an hour fails (Feishu chat-list timeout included); fresh reads are ok", () => {
	const now = Date.parse("2026-12-05T12:00:00Z");
	const rows = [{ name: "Feishu", last_ok: "2026-12-05T09:00:00Z", error_at: "2026-12-05T11:55:00Z", last_error: "lark-cli im +chat-list: timed out after 60s" },
		{ name: "WeChat: A", last_ok: "2026-12-05T11:59:00Z", error_at: "2026-12-05T11:00:00Z", last_error: "x" }];
	const r = checkSources(rows, now);
	assert.match(r.fail, /Feishu: no good read for 3 h \(lark-cli im \+chat-list: timed out/);
	assert.doesNotMatch(r.fail, /WeChat/);
	assert.equal(checkSources([rows[1]], now).fail, undefined);
});

test("4u model step: the same error 3 rounds in a row fails; fewer or none is ok", () => {
	assert.match(checkModel({ error: "token expired", n: 3 }).fail, /4u model step failed 3 rounds in a row: token expired/);
	assert.equal(checkModel({ error: "x", n: 2 }).fail, undefined);
	assert.equal(checkModel(null).fail, undefined);
});

test("nightly and pi bump read what scripts/nightly.mjs wrote (kv nightly); no record = skip", () => {
	assert.equal(checkNightly(undefined).skip, true);
	assert.match(checkNightly({ ok: false, text: "2 tests broke since yesterday; likely commits abc" }).fail, /2 tests broke/);
	assert.equal(checkNightly({ ok: true }).fail, undefined);
	assert.equal(checkNightly({ ok: false, text: "x", at: "2026-12-16T20:12:14Z" }).run, "2026-12-16T20:12:14Z", "the alert names its nightly run (sent once per run)");
	assert.match(checkPiBump({ ok: true, bump: { from: "1.6.0", to: "1.8.0", kept: false } }).fail, /pi 1\.8\.0 broke tests; staying on 1\.6\.0/);
	assert.equal(checkPiBump({ ok: true, bump: { from: "1.6.0", to: "1.8.0", kept: true } }).fail, undefined);
	// phi 2026-12-26: "broke tests" was said also when the update's PR was closed or gave no result in time.
	assert.equal(checkPiBump({ ok: true, bump: { from: "1.6.0", to: "1.8.0", url: "https://x/pull/9", kept: false, why: "its PR was closed" } }).fail, "pi 1.8.0 not merged: its PR was closed; staying on 1.6.0 (https://x/pull/9)");
	assert.equal(checkPiBump({ ok: true }).fail, undefined, "no newer pi tonight: ok");
	// phi 2026-12-26: its Mac job runs no tests any more, so its row has no `ok`; a pi that did not go in is still told.
	const at = "2026-12-27T20:05:00Z", bump = { from: "1.6.0", to: "1.8.0", kept: false };
	assert.match(checkPiBump({ at, bump }).fail, /pi 1\.8\.0 broke tests; staying on 1\.6\.0/);
	assert.deepEqual(checkPiBump({ at }), {}, "no newer pi: an older alert ends");
	assert.equal(checkNightly({ at, bump }).skip, true, "no tests ran: neither red nor green");
});

// tools 12-25: every red file has an issue and an owner (nightly-issues.ts), so the alert is only for a red that names no file.
test("nightly alert: only for a red without a file; files go out as tasks; a green night is ok (closes it)", () => {
	assert.deepEqual(checkNightly({ ok: false, text: "main broke: s x1", failures: [{ file: "tests/s.test.mjs", name: "s1" }] }), { skip: true });
	assert.deepEqual(checkNightly({ ok: false, text: "package personal broke", packages: [{ name: "personal", code: 1, failed: ["tests/p.test.mjs"], breaks: ["tests/p.test.mjs"] }] }), { skip: true });
	assert.match(checkNightly({ ok: false, text: "package personal broke", packages: [{ name: "personal", code: 1 }] }).fail, /package personal broke/);
	assert.match(checkNightly({ ok: false, text: "main broke: coverage 60%", failures: [] }).fail, /coverage 60%/);
	assert.deepEqual(checkNightly({ ok: true, lastGreen: "abc" }), {});
});

test("runChecks: a check that throws becomes its own failure, the rest still run", async () => {
	const r = await runChecks([{ id: "a", run: () => { throw new Error("boom"); } }, { id: "b", run: () => ({}) }]);
	assert.deepEqual(r, [{ id: "a", fail: "check a failed to run: boom" }, { id: "b" }]);
});

// The phi release script wrote its own 4u items (fetch failing, relay deploy given up); it now only records them.
test("release: git fetch failing 5 times in a row or a relay deploy given up fails; otherwise ok", () => {
	assert.match(checkRelease({ fetchFails: 5, deployFailed: "" }).fail, /git fetch failed 5 or more times in a row/);
	// mlinfra #606 renamed mk to mls; the alert named the old command (brook 12-18).
	assert.match(checkRelease({ fetchFails: 5, deployFailed: "" }).fail, /check the proxy: mls net\)/);
	assert.match(checkRelease({ fetchFails: 0, deployFailed: { sha: "abc", tries: 3 } }).fail, /relay did not deploy for abc after 3 tries/);
	assert.equal(checkRelease({ fetchFails: 2, deployFailed: { sha: "abc", tries: 1 } }).fail, undefined);
});

// brook 2026-12-21 (dev-loop): 51 broken upgrade checks went unseen (release.mjs's 4u add was refused). Rule: the base
// records it in kv release-upgrade-broken and this check alerts phi until a check passes.
test("release: a broken upgrade check fails the release check, naming why", () => {
	assert.match(checkRelease({ fetchFails: 0, deployFailed: "", upgradeBroken: { sha: "abc+p", why: "pi offered the model no job tool" } }).fail, /upgrade check is broken \(pi offered the model no job tool\); abc\+p went live without it/);
	assert.equal(checkRelease({ fetchFails: 0, deployFailed: "", upgradeBroken: "" }).fail, undefined);
});

// phi 2026-12-25: 57 notices in release.log never arrived (a 4u add, always refused). A rollback is a row now; no row or "" is nothing to report.
test("a release that was rolled back is told, with both releases and the reason; it clears with the row", () => {
	const ok = { fetchFails: 0, deployFailed: "" }, row = { release: "b65e5d6a+personal-01e204d1", to: "601c9d33+personal-3fb71655", why: "1 of 15 sessions not back within 2 min", at: 1 };
	assert.match(checkRelease({ ...ok, rolledBack: row }).fail, /b65e5d6a\+personal-01e204d1 was rolled back to 601c9d33\+personal-3fb71655: 1 of 15 sessions not back within 2 min; see/);
	assert.match(checkRelease({ ...ok, fetchFails: 5, rolledBack: row }).fail, /was rolled back.*git fetch failed/);
	for (const none of [undefined, "", null, {}]) assert.equal(checkRelease({ ...ok, rolledBack: none }).fail, undefined);
});

// Since brook 12-06 the failures come from main as pinned, run before the bump; a reverted pi no longer hides them (12-25).
test("a red night on a reverted pi: main's own failure and the bump each say their part", () => {
	const n = { ok: false, text: "ratchet red", bump: { from: "1.6.0", to: "1.8.0", kept: false } };
	assert.match(checkNightly(n).fail, /ratchet red/);
	assert.match(checkPiBump(n).fail, /pi 1\.8\.0 broke tests/);
});

// brook 12-10 (approved plan): "health check goes directly to corresponding agents, deterministic, by rule match".
test("an owned check goes to its agent, not the 4u list; a pass sends 'fixed'", async () => {
	const sent = [], deliver = async r => { sent.push(r); };
	const r = await applyResults([{ id: "memory", fail: "swap 4 of 5 GB" }, { id: "nightly" }, { id: "sources", fail: "no good read" }], deliver, owners);
	assert.deepEqual(sent, [{ to: "ops", from: HEALTH, key: "memory", text: "swap 4 of 5 GB", daily: true }, { to: "app", from: HEALTH, key: "nightly", text: "", fixed: true },
		{ to: "main", from: HEALTH, key: "sources", text: "no good read" }], "a check nobody listed goes to the lead");
	assert.deepEqual(r.sent, ["memory", "sources"]);
});

test("a nightly alert carries its run to delivery, so it is sent once per run", async () => {
	const sent = [], deliver = async r => { sent.push(r); };
	await applyResults([{ id: "nightly", fail: "nightly: red", run: "2026-12-16T20:12:14Z" }], deliver, owners);
	assert.deepEqual(sent, [{ to: "app", from: HEALTH, key: "nightly", text: "nightly: red", run: "2026-12-16T20:12:14Z" }]);
});

test("4u model step: one error is one alert, however many rounds it lasts", async () => {
	const { checkModel } = await import("../../plugins/health/runner.ts"), error = "pi-codex: token refresh failed (401)";
	assert.deepEqual(checkModel({ error, n: 4 }), checkModel({ error, n: 90 })); assert.match(checkModel({ error, n: 3 }).fail, /token refresh failed/);
});
