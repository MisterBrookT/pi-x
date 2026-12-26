// @area health @speed commit
// The nightly's issues and owner tasks (plugins/health/nightly-issues.ts); the issue cases moved here from runner.test.mjs.
import test from "node:test";
import assert from "node:assert/strict";
const { assignTask, issueRepo, nightlyIssueUpdates, openIssueRows, taskText, trackNightly } = await import("../../plugins/health/nightly-issues.ts");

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
	const t = { state: [], done: "", now: undefined, created: [], comments: [], told: [], tasks: [], reopened: [], logged: [], failOn: undefined, begun: "", open: [], closed: [], cutAfter: undefined };
	t.io = { repo: () => "o/r", nightly: () => t.now, done: () => t.done, markDone: at => { t.done = at; }, load: () => structuredClone(t.state), save: s => { t.state = structuredClone(s); }, log: m => t.logged.push(m),
		begun: () => t.begun, markBegun: at => { t.begun = at; }, openIssues: async () => structuredClone(t.open),
		upsert: async u => { if (u.file === t.failOn) throw new Error("gh: HTTP 502"); if (u.issue) { if (u.reopen) { t.reopened.push(u.issue); t.open.push({ number: u.issue, title: u.file, body: "" }); } t.comments.push([u.issue, u.body]); return u.issue; } t.created.push(u.file); const number = 100 + t.created.length; t.open.push({ number, title: u.file, body: u.body });
			if (u.file === t.cutAfter) await new Promise(() => {}); // the process is replaced here: created on GitHub, nothing after it runs
			return number; },
		close: async (issue, body) => { if (t.failOn === issue) throw new Error("gh: HTTP 502"); t.open = t.open.filter(i => i.number !== issue); t.closed.push([issue, body]); },
		assign: async h => { t.tasks.push([h.title, h.issue, h.kind]); }, stillOpen: async (rows, day) => { t.told.push([rows.map(r => r.file), day.slice(0, 10)]); } };
	t.tick = async n => { t.now = n; return trackNightly(t.io); };
	return t;
}

test("#204: the real week: one issue per file, a comment on each later red night", async () => {
	const t = tracker();
	for (const n of WEEK) assert.equal(await t.tick(n), true);
	assert.equal(t.created.filter(f => f === PIXELS).length, 1, "one issue per file, however many nights");
	assert.equal(t.created.length, new Set(WEEK.flatMap(n => n.failures.map(f => f.file))).size);
	const issue = t.state.find(r => r.file === PIXELS).issue;
	assert.deepEqual(t.comments.filter(c => c[0] === issue).map(c => c[1].split("\n")[0]), ["Red in the nightly of 2026-12-18T20:05:00.000Z.", "Red in the nightly of 2026-12-19T20:05:00.000Z.", "Red in the nightly of 2026-12-20T20:05:00.000Z."]);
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

test("#204: 'passed when rerun' counts as a red night for a file red earlier that week, and only for such a file", async () => {
	const t = tracker();
	await t.tick(night(19, [PIXELS]));
	await t.tick(night(20, [], { flaky: [PIXELS, PASTE] }));
	assert.match(t.comments[0][1], /failed, then passed when rerun alone/);
	assert.deepEqual(t.created, [PIXELS], "a file flaky for the first time opens nothing");
});

test("#204: one green night closes nothing; a red night on a reverted pi still files main's failures", async () => {
	const t = tracker();
	await t.tick(night(19, [PIXELS]));
	assert.equal(await t.tick(night(20, [])), true);
	assert.equal(await t.tick({ ...night(21, [PIXELS]), bump: { from: "1.6.0", to: "1.8.0", kept: false } }), true);
	assert.deepEqual([t.created.length, t.comments.length], [1, 1]);
	assert.deepEqual(nightlyIssueUpdates(night(20, [])).files, []);
});

// tools 2026-12-25 (nightly owners): "a new break goes as a tracked task to the live session that owns that code ... The issue
// stays as the record ... A new break still open after 2 nights sends one chat message to tools ... reopen that issue."
const phi = (file, kind = "break") => ({ repo: "phi", file, kind });
test("a handed-out file goes to its owner once, with its issue; a later night does not send it again", async () => {
	const t = tracker(), n = night(15, [PIXELS, PASTE], { handout: [phi(PIXELS)] });
	await t.tick(n); await t.tick(n); await t.tick(night(16, [PIXELS]));
	assert.deepEqual(t.tasks, [[PIXELS, 101, "break"]]);
});

test("a task that could not be sent is tried again; the issue is not written twice", async () => {
	const t = tracker(), n = night(15, [PIXELS], { handout: [phi(PIXELS)] }), assign = t.io.assign;
	t.io.assign = async () => { throw new Error("no session"); };
	assert.equal(await t.tick(n), false);
	t.io.assign = assign;
	assert.equal(await t.tick(n), true);
	assert.deepEqual([t.tasks.length, t.created.length, t.comments.length], [1, 1, 0]);
});

test("pi-x's break gets its own issue on a night phi is green; a handed-out flaky file gets one too, not told later", async () => {
	const t = tracker(), p = "tests/chat/a.test.mjs", q = "tests/chat/q.test.mjs", personal = (file, kind) => ({ repo: "personal", file, kind });
	await t.tick({ ok: false, at: "2026-12-15T20:05:00.000Z", failures: [], packages: [{ name: "personal", code: 1, sha: "abc", failed: [p, q], breaks: [p], known: [{ file: q }] }], handout: [personal(p, "break"), personal(q, "flaky")] });
	assert.deepEqual(t.created, [`pix: ${p}`, `pix: ${q}`]);
	assert.deepEqual(t.tasks.map(x => x[2]), ["break", "flaky"]);
	await t.tick(night(17, []));
	assert.deepEqual(t.told, [[[`pix: ${p}`], "2026-12-17"]], "the flaky file is never told");
});

test("a break still open 2 nights later is told to tools once, not after a fix closed it", async () => {
	const t = tracker();
	await t.tick(night(15, [PIXELS, PASTE])); await t.tick(night(16, [PIXELS]));
	assert.deepEqual(t.told, []);
	t.open = t.open.filter(i => i.title !== PASTE);
	await t.tick(night(17, [PIXELS])); await t.tick(night(18, [PIXELS]));
	assert.deepEqual(t.told, [[[PIXELS], "2026-12-17"]]);
});

test("a closed issue is reopened when its file breaks again, and its 2 nights start over", async () => {
	const t = tracker();
	await t.tick(night(15, [PIXELS])); t.open = [];
	await t.tick(night(18, [PIXELS]));
	assert.deepEqual([t.reopened, t.created, t.told], [[101], [PIXELS], []]);
	await t.tick(night(20, [PIXELS]));
	assert.deepEqual(t.told, [[[PIXELS], "2026-12-20"]]);
});

// tools 2026-12-27: my-agent-config #162 was fixed an hour after the nightly found it, passed in the next nights, stayed open, and the lead was told.
const EDGE = "tests/foryou/flow-strip-left-edge.test.mjs", gh = (day, breaks = [], more = {}) => ({ ok: !breaks.length, whole: ["pix"], at: `2026-12-${day}T20:05:00.000Z`, failures: breaks.map(f => ({ file: `pix: ${f}`, name: "red" })), ...more });
test("a break that passes on 2 whole nights in a row: its issue is closed with both nights, nobody is told", async () => {
	const t = tracker();
	await t.tick(gh(24, [EDGE, "tests/b.test.mjs"])); await t.tick(gh(25, ["tests/b.test.mjs"])); assert.deepEqual(t.closed, [], "one night is not enough");
	await t.tick(gh(26, ["tests/b.test.mjs"]));
	assert.deepEqual(t.closed, [[101, "Not red in the nightlies of 2026-12-25T20:05:00.000Z and 2026-12-26T20:05:00.000Z: closed. It is opened again when the file is red."]]);
	assert.deepEqual(t.told, [[["pix: tests/b.test.mjs"], "2026-12-26"]], "only the one that is still red");
	await t.tick(gh(27, [])); await t.tick(gh(28, [EDGE])); assert.deepEqual([t.closed.map(c => c[0]), t.reopened], [[101, 102], [101]], "red again: opened again; the other one has passed twice by now");
});

test("nights that prove nothing: a run that broke off, the other repo's night, a flaky or quarantined pass, red in between", async () => {
	for (const between of [[gh(25, [], { ok: false, whole: [], problem: true }), gh(26)], [night(25, []), night(26, [])], [gh(25), gh(26, [], { flaky: [`pix: ${EDGE}`] }), gh(27)], [gh(25), gh(26, [], { known: [{ file: `pix: ${EDGE}` }] }), gh(27)], [gh(25), gh(26, [EDGE]), gh(27)]]) {
		const t = tracker(); await t.tick(gh(24, [EDGE])); for (const n of between) await t.tick(n);
		assert.deepEqual(t.closed, []); assert.equal(t.open.length, 1);
	}
});

test("closing: a failed call is tried again; an issue someone closed gets no comment; phi's green Mac night counts for phi", async () => {
	const t = tracker(); await t.tick(gh(24, [EDGE])); await t.tick(gh(25)); t.failOn = 101;
	assert.equal(await t.tick(gh(26)), false); t.failOn = undefined; assert.equal(await t.tick(gh(26)), true); assert.equal(t.closed.length, 1);
	const u = tracker(); await u.tick(night(24, [PIXELS])); u.open = []; await u.tick(night(25, [])); await u.tick(night(26, [])); assert.deepEqual([u.closed, u.state[0].since], [[], undefined]);
	const v = tracker(); await v.tick(night(24, [PIXELS])); await v.tick(night(25, [])); await v.tick(night(26, [])); assert.deepEqual(v.closed.map(c => c[0]), [101]);
});

test("the task: to the live session of the culprit's PR, else the repo's owner, else the lead; its text has the record and the limits", async () => {
	const sent = [], deliver = async r => { sent.push(r); }, h = { repo: "phi", file: PIXELS, title: PIXELS, kind: "break", issue: 7, day: "d", culprit: { sha: "abc1234", pr: 9, title: "colors" } };
	const owners = { asks: {}, lead: "main", repos: { phi: "app", "pi-x": "ext" }, checks: { memory: "ops", nightly: "app" }, skip: [], atOnce: 1 };
	await assignTask(h, { issues: "o/r", owners, deliver, prSession: async () => "worker-1" });
	await assignTask({ ...h, repo: "personal" }, { issues: "o/r", owners, deliver, prSession: async () => undefined });
	await assignTask(h, { issues: "o/r", owners, prSession: async () => undefined, deliver: async r => { if (r.to === "app") throw new Error("gone"); sent.push(r); } });
	assert.deepEqual(sent.map(r => r.to), ["worker-1", "ext", "main"]);
	assert.match(sent[2].text, /^app could not be started \(gone\)/);
	const text = taskText(h, "o/r", "main");
	for (const part of [/culprit: #9 \(colors\)/, /issues\/7/, /Rerun: node .*flow-ui-net-pixels/, /failing test first/, /never skip, loosen or delete a test/, /Fixes o\/r#7/]) assert.match(text, part);
	assert.match(taskText({ ...h, culprit: { unknown: "over the bisect bound" } }, "o/r"), /culprit: unknown \(over the bisect bound\)/);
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
	const { issueRepo } = await import("../../plugins/health/nightly-issues.ts");
	const { setKnobs } = await import("../helpers/knobs-file.mjs");
	const env = process.env.PHI_HEALTH_REPO; delete process.env.PHI_HEALTH_REPO;
	try {
		setKnobs(undefined); assert.equal(issueRepo(), undefined);
		setKnobs({ dev: { issueRepo: "o/private" } }); assert.equal(issueRepo(), "o/private");
		process.env.PHI_HEALTH_REPO = "o/env"; assert.equal(issueRepo(), "o/env");
	} finally { setKnobs(undefined); if (env === undefined) delete process.env.PHI_HEALTH_REPO; else process.env.PHI_HEALTH_REPO = env; }
});
