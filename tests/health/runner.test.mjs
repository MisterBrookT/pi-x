// @area health @speed commit
// @passes-on-base brook 12-06 nightly item text test: the runner passes the text through; the failing-first check is tests/scripts/culprit.test.mjs
// brook 2026-12-05 (4u alerts B v2, approved): "ONE health runner (source "health"): plugins/health becomes it. Merge phi
// health, phi nightly (scripts/nightly.mjs writes its result; the runner reads it) and 4u's self-reports (model step
// streak, account-alert.ts) into a small list of checks: account logins, source reads (incl. Feishu chat-list timeouts),
// 4u model step, nightly tests, pi bump breaking tests. Each check gives ok | fail(detail). Fail -> upsert one item
// key=check id (count+1, last_seen, newest detail); ok -> auto-close it with "passed <time>". Delete Mac load."
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const tmp = () => mkdtempSync(join(tmpdir(), "health-run-"));
const db = await import("../../plugins/foryou/db.ts");
const { applyResults, runChecks, CHECKS, checkAccounts, checkSources, checkModel, checkNightly, checkPiBump, checkRelease, HEALTH } = await import("../../plugins/health/runner.ts");

test("fail upserts ONE item per check id (count+1, last_seen, newest text); ok closes it with 'passed <time>'", async () => {
	const dir = tmp(), t1 = new Date("2026-12-05T10:00:00Z"), t2 = new Date("2026-12-05T10:10:00Z"), t3 = new Date("2026-12-05T10:20:00Z");
	await applyResults([{ id: "4u-model", fail: "4u model step failed 3 rounds: token expired" }], dir, t1);
	await applyResults([{ id: "4u-model", fail: "4u model step failed 4 rounds: token expired" }], dir, t2);
	let open = db.openItems(dir).filter(i => i.source === HEALTH);
	assert.equal(open.length, 1);
	assert.equal(open[0].source_key, "health:4u-model");
	assert.equal(open[0].title, "4u model step failed 4 rounds: token expired");
	assert.deepEqual([open[0].extra.count, open[0].extra.last_seen], [2, t2.toISOString()]);
	await applyResults([{ id: "4u-model" }], dir, t3);
	open = db.openItems(dir).filter(i => i.source === HEALTH);
	assert.equal(open.length, 0);
	assert.equal(db.allItems(dir).find(i => i.source_key === "health:4u-model").closed_why, `passed ${t3.toISOString()}`);
	db.closeDb(dir);
});

test("a check that has nothing to say (skip) leaves its item alone", async () => {
	const dir = tmp();
	await applyResults([{ id: "sources", fail: "Feishu unread" }], dir);
	await applyResults([{ id: "sources", skip: true }], dir);
	assert.equal(db.openItems(dir).filter(i => i.source_key === "health:sources").length, 1);
	db.closeDb(dir);
});

// brook 12-06 (config PR 2): + config, a config.json that breaks the schema while Phi runs.
test("the checks are the small agreed list, Mac load is not one of them", () => {
	assert.deepEqual(CHECKS.map(c => c.id), ["config", "accounts", "sources", "4u-model", "nightly", "pi-bump", "memory", "disk", "release"]);
	assert.ok(!existsSync(new URL("../../plugins/health/load-watch.ts", import.meta.url)), "load-watch is gone");
	assert.ok(!existsSync(new URL("../../plugins/foryou/account-alert.ts", import.meta.url)), "account-alert folded into the runner");
});

test("accounts: a dead login fails with its re-login command; none dead is ok", () => {
	const r = checkAccounts({ outcomes: { apple: { reason: "dead" }, x: { reason: "ok" } }, homes: { apple: "/Users/b/.codex-apple" }, home: "/Users/b" });
	assert.match(r.fail, /apple is signed out .*CODEX_HOME=~\/\.codex-apple codex login --device-auth/);
	assert.equal(checkAccounts({ outcomes: { x: { reason: "ok" } } }).fail, undefined);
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
	assert.match(checkPiBump({ ok: true, bump: { from: "1.6.0", to: "1.8.0", kept: false } }).fail, /pi 1\.8\.0 broke tests; staying on 1\.6\.0/);
	assert.equal(checkPiBump({ ok: true, bump: { from: "1.6.0", to: "1.8.0", kept: true } }).fail, undefined);
	assert.equal(checkPiBump({ ok: true }).fail, undefined, "no newer pi tonight: ok");
});

// brook 2026-12-06: the loop ends at this item; brook hands it to a session, so its text is the night's self-contained
// failure text (tests, culprit PR, first error, rerun command), and the next green night closes it.
test("nightly item: the failure text as is; a green night is ok (closes it)", () => {
	const text = "main broke: screen-state x3 red since #124 (inspector); first: tests/core/screen-state.test.mjs > s1: expected 3; rerun: node --test tests/core/screen-state.test.mjs";
	assert.equal(checkNightly({ ok: false, text, failures: [{ file: "tests/core/screen-state.test.mjs", name: "s1", error: "expected 3" }] }).fail, `nightly: ${text}`);
	assert.deepEqual(checkNightly({ ok: true, lastGreen: "abc" }), {});
});

test("runChecks: a check that throws becomes its own failure, the rest still run", async () => {
	const r = await runChecks([{ id: "a", run: () => { throw new Error("boom"); } }, { id: "b", run: () => ({}) }]);
	assert.deepEqual(r, [{ id: "a", fail: "check a failed to run: boom" }, { id: "b" }]);
});

// The phi release script wrote its own 4u items (fetch failing, relay deploy given up); it now only records them.
test("release: git fetch failing 5 times in a row or a relay deploy given up fails; otherwise ok", () => {
	assert.match(checkRelease({ fetchFails: 5, deployFailed: "" }).fail, /git fetch failed 5 times in a row/);
	assert.match(checkRelease({ fetchFails: 0, deployFailed: { sha: "abc", tries: 3 } }).fail, /relay did not deploy for abc after 3 tries/);
	assert.equal(checkRelease({ fetchFails: 2, deployFailed: { sha: "abc", tries: 1 } }).fail, undefined);
});

test("a red night on a reverted pi is the pi-bump check's failure only", () => {
	const n = { ok: false, text: "ratchet red", bump: { from: "1.6.0", to: "1.8.0", kept: false } };
	assert.equal(checkNightly(n).fail, undefined);
	assert.match(checkPiBump(n).fail, /pi 1\.8\.0 broke tests/);
});

// brook 12-10 (approved plan): "health check goes directly to corresponding agents, deterministic, by rule match".
test("an owned check goes to its agent, not the 4u list; a pass sends 'fixed'; an old item of it is closed", async () => {
	const { OWNER } = await import("../../plugins/health/runner.ts");
	assert.deepEqual(OWNER, { nightly: "phi", "pi-bump": "phi", release: "phi", memory: "hub", disk: "hub" });
	const dir = tmp(), sent = [], deliver = async r => { sent.push(r); };
	db.insertItem({ title: "old memory item", source: HEALTH, sourceKey: "health:memory", who: HEALTH, created: "2026-12-09T00:00:00Z" }, dir);
	const r = await applyResults([{ id: "memory", fail: "swap 4 of 5 GB" }, { id: "nightly" }, { id: "accounts", fail: "apple is signed out" }], dir, new Date(), deliver);
	assert.deepEqual(sent, [{ to: "hub", from: HEALTH, key: "memory", text: "swap 4 of 5 GB" }, { to: "phi", from: HEALTH, key: "nightly", text: "", fixed: true }]);
	assert.deepEqual(r.sent, ["memory"]);
	assert.deepEqual(db.openItems(dir).map(i => i.source_key), ["health:accounts"], "only the check that needs brook is a 4u item");
	assert.equal(db.allItems(dir).find(i => i.title === "old memory item").closed_why, "sent to hub");
	db.closeDb(dir);
});
