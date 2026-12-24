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
const { applyResults, runChecks, CHECKS, checkAccounts, checkSources, checkModel, checkNightly, checkPiBump, checkRelease, nightlyIssueUpdates, trackNightly, openIssueRows, HEALTH } = await import("../../plugins/health/runner.ts");

// Issue #204: "A red nightly opens or updates one issue per failing file (title = the file) ... A file red on 2 nights
// within 7 goes to the lead as well as the owner, saying how many nights. 'Passed when rerun' does not end an alert for a
// file that was red on an earlier night that week." The week is the base's real nightly results, 12-15 to 12-20
// (~/.phi/logs/nightly.log): flow-ui-net-pixels was red on 12-15, 12-18, 12-19 and 12-20.
const PIXELS = "tests/remote/web/flow-ui-net-pixels.test.mjs", FORMATS = "tests/remote/files/flow-file-preview-formats.test.mjs", PASTE = "tests/remote/web/flow-term-paste-image.test.mjs";
const night = (day, files, more = {}) => ({ ok: !files.length, at: `2026-12-${day}T20:05:00.000Z`, failures: files.map(file => ({ file, name: "case", error: "red" })), ...more });
const WEEK = [
	night(15, [PIXELS]),
	night(16, ["tests/core/flow-hermetic-home.test.mjs", "tests/remote/web/flow-appearance.test.mjs"]),
	night(17, [FORMATS, "tests/remote/hub/hub-handoff.test.mjs"]),
	night(18, [FORMATS, "tests/remote/hub/flow-page-reload.test.mjs", "tests/remote/hub/hub-handoff.test.mjs", PIXELS]),
	night(19, ["tests/flow-dead-code.test.mjs", "tests/remote/hub/flow-term-host-hub-restart.test.mjs", PASTE, PIXELS]),
	night(20, [FORMATS, "tests/remote/hub/flow-term-host-hub-restart.test.mjs", PASTE, PIXELS]),
];
/** A fake of everything trackNightly touches: the kv rows in memory, issues and alerts recorded. */
function tracker() {
	const t = { state: [], done: "", now: undefined, created: [], comments: [], told: [], logged: [], failOn: undefined, begun: "", open: [], cutAfter: undefined };
	t.io = { repo: () => "o/r", nightly: () => t.now, done: () => t.done, markDone: at => { t.done = at; }, load: () => structuredClone(t.state), save: s => { t.state = structuredClone(s); }, log: m => t.logged.push(m),
		begun: () => t.begun, markBegun: at => { t.begun = at; }, openIssues: async () => structuredClone(t.open),
		upsert: async u => { if (u.file === t.failOn) throw new Error("gh: HTTP 502"); if (u.issue) { t.comments.push([u.issue, u.body]); return u.issue; } t.created.push(u.file); const number = 100 + t.created.length; t.open.push({ number, title: u.file, body: u.body });
			if (u.file === t.cutAfter) await new Promise(() => {}); // the process is replaced here: created on GitHub, nothing after it runs
			return number; },
		escalate: async r => { t.told.push([r.file, r.nights.length, r.day.slice(0, 10)]); } };
	t.tick = async n => { t.now = n; return trackNightly(t.io); };
	return t;
}

test("#204: the real week: one issue per file, a comment on each later red night, the pixels file told on its second night", async () => {
	const t = tracker();
	for (const n of WEEK) assert.equal(await t.tick(n), true);
	assert.equal(t.created.filter(f => f === PIXELS).length, 1, "one issue per file, however many nights");
	assert.equal(t.created.length, new Set(WEEK.flatMap(n => n.failures.map(f => f.file))).size);
	const issue = t.state.find(r => r.file === PIXELS).issue;
	assert.deepEqual(t.comments.filter(c => c[0] === issue).map(c => c[1].split("\n")[0]), ["Red in the nightly of 2026-12-18T20:05:00.000Z.", "Red in the nightly of 2026-12-19T20:05:00.000Z.", "Red in the nightly of 2026-12-20T20:05:00.000Z."]);
	assert.deepEqual(t.told.filter(x => x[0] === PIXELS), [[PIXELS, 2, "2026-12-18"], [PIXELS, 3, "2026-12-19"], [PIXELS, 4, "2026-12-20"]], "told on its second night, with the count");
	assert.deepEqual(t.told.filter(x => x[0] === "tests/core/flow-hermetic-home.test.mjs"), [], "red once: the owner's alert only");
	assert.match(t.comments.find(c => c[0] === issue)[1], /- case: red/);
});

test("#204: the 9-minute tick writes a night once; a new night writes again", async () => {
	const t = tracker();
	await t.tick(WEEK[0]); await t.tick(WEEK[3]);
	const before = [t.created.length, t.comments.length, t.told.length];
	assert.equal(await t.tick(WEEK[3]), false, "the same nightly run again");
	assert.equal(await t.tick(structuredClone(WEEK[3])), false);
	assert.deepEqual([t.created.length, t.comments.length, t.told.length], before);
	assert.equal(await t.tick(WEEK[4]), true);
	assert.equal(t.comments.length, before[1] + 1, "the pixels issue gets the new night");
});

test("#204: a gh call that fails is logged and repeats nothing already written", async () => {
	const t = tracker();
	t.failOn = "tests/remote/hub/hub-handoff.test.mjs";
	assert.equal(await t.tick(WEEK[2]), false);
	assert.deepEqual(t.created, [FORMATS], "the first file's issue exists");
	assert.match(t.logged[0], /nightly issues not written, trying again: gh: HTTP 502/);
	assert.equal(await t.tick(WEEK[2]), false, "still failing: tried again");
	assert.deepEqual(t.created, [FORMATS], "and the first issue is not opened twice");
	t.failOn = undefined;
	assert.equal(await t.tick(WEEK[2]), true);
	assert.deepEqual(t.created, [FORMATS, "tests/remote/hub/hub-handoff.test.mjs"]);
	assert.deepEqual(t.comments, []);
});

// tools 12-24: the nightly of 12-23 had 9 red files; the session filing them restarted onto a new release right after GitHub
// created the third issue and before its number was saved.
test("a run cut off between create and save: the next tick adopts that issue, files the rest and logs the cut", async () => {
	const t = tracker(), files = Array.from({ length: 9 }, (_, i) => `tests/f${i + 1}.test.mjs`), n = night(23, files);
	t.cutAfter = files[2];
	void t.tick(n);
	await new Promise(r => setTimeout(r, 20));
	assert.equal(t.created.length, 3);
	assert.equal(t.state.find(r => r.file === files[2]).issue, undefined, "cut before the save");
	t.cutAfter = undefined;
	assert.equal(await t.tick(n), true);
	assert.deepEqual(t.created, files, "9 issues, no duplicate");
	assert.deepEqual(t.comments, [], "an issue that already carries this night gets no comment");
	assert.deepEqual(t.state.map(r => r.issue), t.open.map(i => i.number));
	assert.equal(t.logged.length, 1);
	assert.match(t.logged[0], /cut off after 2 of 9 files/);
});

test("the oldest open issue with the file's title is used, over a recorded duplicate that was closed", async () => {
	const t = tracker();
	t.state = [{ file: PIXELS, issue: 153, nights: [WEEK[0].at], written: WEEK[0].at }];
	t.open = [{ number: 160, title: PIXELS, body: "x" }, { number: 152, title: PIXELS, body: "x" }];
	assert.equal(await t.tick(WEEK[3]), true);
	assert.equal(t.state.find(r => r.file === PIXELS).issue, 152);
	assert.equal(t.comments.find(c => c[0] === 152)?.[1].split("\n")[0], "Red in the nightly of 2026-12-18T20:05:00.000Z.");
	assert.ok(!t.created.includes(PIXELS));
});

test("open issues are read from every page, pull requests left out", () => {
	assert.deepEqual(openIssueRows([[{ number: 2, title: "a", body: null }, { number: 3, title: "a", body: "", pull_request: {} }], [{ number: 1, title: "b", body: "y" }]]),
		[{ number: 2, title: "a", body: "" }, { number: 1, title: "b", body: "y" }]);
});

test("#204: two nights more than 7 days apart are not a repeat; an old night does not block a real one", async () => {
	const t = tracker();
	await t.tick(night("05", [PIXELS])); await t.tick(night(15, [PIXELS]));
	assert.deepEqual(t.told, [], "12-05 and 12-15: one night in the window");
	await t.tick(night(16, [PIXELS]));
	assert.deepEqual(t.told, [[PIXELS, 2, "2026-12-16"]]);
});

test("#204: 'passed when rerun' counts as a red night for a file red earlier that week, and only for such a file", async () => {
	const t = tracker();
	await t.tick(night(19, [PIXELS]));
	await t.tick(night(20, [], { flaky: [PIXELS, PASTE] }));
	assert.deepEqual(t.told, [[PIXELS, 2, "2026-12-20"]]);
	assert.match(t.comments[0][1], /failed, then passed when rerun alone/);
	assert.deepEqual(t.created, [PIXELS], "a file flaky for the first time opens nothing");
});

test("#204: a green night closes nothing; a red night on a reverted pi is not the tests'", async () => {
	const t = tracker();
	await t.tick(night(19, [PIXELS]));
	assert.equal(await t.tick(night(20, [])), true);
	assert.equal(await t.tick({ ...night(21, [PIXELS]), bump: { from: "1.6.0", to: "1.8.0", kept: false } }), false);
	assert.deepEqual([t.created.length, t.comments.length, t.told.length], [1, 0, 0]);
	assert.deepEqual(nightlyIssueUpdates(night(20, [])).files, []);
});

test("health alerts never change the 4u list", async () => {
	const dir = tmp(), old = db.insertItem({ title: "old health notice", source: HEALTH, sourceKey: "health:accounts" }, dir, { kind: "direct-prompt" });
	await applyResults([{ id: "accounts", fail: "signed out" }, { id: "4u-model", fail: "model failed" }], async () => assert.fail("unowned alerts are not delivered"));
	assert.deepEqual(db.openItems(dir).map(i => i.id), [old.id]);
	assert.equal(db.getItem(old.id, dir).title, "old health notice");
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
	assert.equal(checkNightly({ ok: false, text: "x", at: "2026-12-16T20:12:14Z" }).run, "2026-12-16T20:12:14Z", "the alert names its nightly run (sent once per run)");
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

test("a red night on a reverted pi is the pi-bump check's failure only", () => {
	const n = { ok: false, text: "ratchet red", bump: { from: "1.6.0", to: "1.8.0", kept: false } };
	assert.equal(checkNightly(n).fail, undefined);
	assert.match(checkPiBump(n).fail, /pi 1\.8\.0 broke tests/);
});

// brook 12-10 (approved plan): "health check goes directly to corresponding agents, deterministic, by rule match".
test("an owned check goes to its agent, not the 4u list; a pass sends 'fixed'", async () => {
	const { OWNER } = await import("../../plugins/health/runner.ts");
	assert.deepEqual(OWNER, { nightly: "phi", "pi-bump": "phi", release: "phi", memory: "hub", disk: "hub" });
	const sent = [], deliver = async r => { sent.push(r); };
	const r = await applyResults([{ id: "memory", fail: "swap 4 of 5 GB" }, { id: "nightly" }, { id: "accounts", fail: "apple is signed out" }], deliver);
	assert.deepEqual(sent, [{ to: "hub", from: HEALTH, key: "memory", text: "swap 4 of 5 GB", daily: true }, { to: "phi", from: HEALTH, key: "nightly", text: "", fixed: true }]);
	assert.deepEqual(r.sent, ["memory"]);
});

test("a nightly alert carries its run to delivery, so it is sent once per run", async () => {
	const sent = [], deliver = async r => { sent.push(r); };
	await applyResults([{ id: "nightly", fail: "nightly: red", run: "2026-12-16T20:12:14Z" }], deliver);
	assert.deepEqual(sent, [{ to: "phi", from: HEALTH, key: "nightly", text: "nightly: red", run: "2026-12-16T20:12:14Z" }]);
});

// tools 12-23 (pi-x goes public): "no repo set = log locally, no issue", so a public repo never gets nightly logs by accident.
test("no issue repo: the nightly is logged locally and marked done, no issue is written", async () => {
	const t = tracker();
	t.io.repo = () => undefined;
	assert.equal(await t.tick(WEEK[0]), false);
	assert.deepEqual([t.created, t.comments, t.told], [[], [], []]);
	assert.match(t.logged.join("\n"), /knobs\.dev\.issueRepo is not set/);
	assert.equal(t.done, WEEK[0].at, "not retried every tick");
});

// tools 12-24: nightly issues go to a private repo. The runner lives in Pi sessions, which never see the
// nightly's launchd env, so the repo comes from config knobs.dev.issueRepo (PHI_HEALTH_REPO still wins).
test("the nightly issue repo comes from config knobs.dev.issueRepo; unset = none", async () => {
	const { issueRepo } = await import("../../plugins/health/runner.ts");
	const { setKnobs } = await import("../helpers/knobs-file.mjs");
	const env = process.env.PHI_HEALTH_REPO; delete process.env.PHI_HEALTH_REPO;
	try {
		setKnobs(undefined); assert.equal(issueRepo(), undefined);
		setKnobs({ dev: { issueRepo: "o/private" } }); assert.equal(issueRepo(), "o/private");
		process.env.PHI_HEALTH_REPO = "o/env"; assert.equal(issueRepo(), "o/env");
	} finally { setKnobs(undefined); if (env === undefined) delete process.env.PHI_HEALTH_REPO; else process.env.PHI_HEALTH_REPO = env; }
});
