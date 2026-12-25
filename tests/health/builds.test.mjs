// @area health @speed commit
// brook 2026-12-21 (root-causes item 3, "A red build is loud"): "A PR red or blocked for 15 min, or a release the check
// refused, sends one chat line to the owning session and its lead, once per state change ... A PR with no known owner
// goes to the area's meta." build-scan.ts decides states; builds.ts routes and stores. Scan and alert injected.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
process.env.PHI_HOME = mkdtempSync("/tmp/phi-builds-");
const { buildsRun, recipients, STATE, REFUSAL } = await import("../../plugins/health/builds.ts");
const { kvGet, kvSet } = await import("../../plugins/shared/phidb.ts");

test("build scans use the app and extension repositories, not the config repo", async () => {
	const { DEV_REPOS } = await import("../../plugins/health/dev-repos.ts");
	assert.deepEqual(DEV_REPOS.map(r => r.slug), ["MisterBrookT/phi", "MisterBrookT/pi-x"], "public defaults; the user adds their own in knobs.dev.repos");
	let scanned;
	await buildsRun({ everyMs: 0, now: 0, scan: async ({ repos }) => { scanned = repos; return {}; } });
	assert.deepEqual(scanned, ["MisterBrookT/phi", "MisterBrookT/pi-x"]);
});

const route = async id => id === "s1" ? { name: "dev-loop", lead: "phi" } : {};

test("an owned alert goes to the owner and its lead; an unowned one to the lead of the list", async () => {
	assert.deepEqual(await recipients({ repo: "MisterBrookT/phi", owner: "s1", kind: "red", text: "x" }, route), ["dev-loop", "phi"]);
	assert.deepEqual(await recipients({ repo: "MisterBrookT/pi-x", owner: "gone", kind: "red", text: "x" }, route, () => "main"), ["main"]);
	assert.deepEqual(await recipients({ repo: "MisterBrookT/phi", kind: "red", text: "x" }, route, () => "main"), ["main"]);
});

test("a build alert is one line; a failed delivery throws so the scan does not mark it sent", async () => {
	const { makeNotify } = await import("../../plugins/health/builds.ts");
	const got = [];
	await makeNotify(async r => { got.push(r.text); }, route)({ repo: "r", owner: "s1", kind: "red", text: "a\n  b" });
	assert.deepEqual(got, ["a b", "a b"]);
	await assert.rejects(makeNotify(async () => { throw new Error("no"); }, route)({ repo: "r", kind: "red", text: "x" }));
});

test("the scan gets repos, previous state and refusal; its state is stored; a new refusal scans at once", async () => {
	const calls = [], sent = [];
	const scan = async o => { calls.push(o); await o.notify({ repo: "MisterBrookT/phi", number: 7, owner: "s1", kind: "red", text: "test failed: x", run: "r1" }); return { n: calls.length }; };
	const deliver = async r => { sent.push(r); };
	assert.equal(await buildsRun({ now: 1_000_000, scan, deliver, route, repos: ["MisterBrookT/phi"] }), true);
	assert.deepEqual(calls[0].repos, ["MisterBrookT/phi"]);
	assert.equal(calls[0].refusal, null);
	assert.deepEqual(kvGet(STATE, null), { n: 1 });
	assert.deepEqual(sent.map(s => [s.to, s.key, s.run]), [["dev-loop", "build:MisterBrookT/phi#7:red", "r1"], ["phi", "build:MisterBrookT/phi#7:red", "r1"]]);
	assert.equal(await buildsRun({ now: 1_000_010, scan, deliver, route, repos: [] }), false, "throttled");
	kvSet(REFUSAL, { sha: "abc", why: "tests red", at: 5 });
	assert.equal(await buildsRun({ now: 1_000_020, scan, deliver, route, repos: [] }), true, "refusal skips the wait");
	assert.deepEqual(calls[1].previous, { n: 1 });
	assert.deepEqual(calls[1].refusal, { sha: "abc", why: "tests red", at: 5 });
	assert.equal(await buildsRun({ now: 1_000_030, scan, deliver, route, repos: [] }), false, "same refusal: no rescan");
});

// brook 2026-12-21 (issue #155): "Draft and closed PRs raise nothing; one alert per red state, to the owner, then the
// lead; a PR opened by a worker has an owner record." phi#183/#184 were opened with a plain `gh pr create` (a worker and
// its lead), never through agent-config/bin/pr, so no pr-owner row existed and the alert said "(no owner recorded)".
const { scanBuilds } = await import("../../plugins/health/build-scan.ts");
const red = (number, extra = {}) => ({ number, headRefOid: `sha${number}`, isDraft: false, mergeable: "MERGEABLE", mergeStateStatus: "BLOCKED", statusCheckRollup: [{ name: "page 1/3", conclusion: "FAILURE", description: "FAIL x" }], ...extra });
const fakeGh = prs => async args => args[0] === "pr" && args.includes("--state") && args[args.indexOf("--state") + 1] === "open" ? prs.filter(p => p.state !== "CLOSED") : [];

test("#155: a draft PR and a closed PR raise nothing (already true on main: isDraft skipped, only open PRs listed)", async () => {
	const said = [];
	const gh = fakeGh([red(1, { isDraft: true }), red(2, { state: "CLOSED" })]);
	let prev = await scanBuilds({ repos: ["o/r"], previous: {}, notify: async a => { said.push(a); }, now: 0, gh, owner: () => "s1" });
	await scanBuilds({ repos: ["o/r"], previous: prev, notify: async a => { said.push(a); }, now: 60 * 60_000, gh, owner: () => "s1" });
	assert.deepEqual(said, []);
});

test("#155: one alert per red state, to the owner then the lead (already true on main)", async () => {
	const sent = [], gh = fakeGh([red(3)]);
	const notify = makeNotifyFor(sent);
	let prev = {};
	for (const now of [0, 16 * 60_000, 30 * 60_000, 90 * 60_000]) prev = await scanBuilds({ repos: ["o/r"], previous: prev, notify, now, gh, owner: () => "s1" });
	assert.deepEqual(sent.map(s => s.to), ["dev-loop", "phi"]);
});
const makeNotifyFor = sent => async a => (await import("../../plugins/health/builds.ts")).makeNotify(async r => { sent.push(r); }, route)(a);

test("#155: a PR opened with a plain `gh pr create` records its opener; a worker's PR records its lead", async () => {
	const { recordPrOwner } = await import("../../plugins/health/builds.ts");
	const out = "remote: ...\nhttps://github.com/MisterBrookT/phi/pull/184\n";
	recordPrOwner({ toolName: "bash", input: { command: "git push && gh pr create --title x --body y" }, content: [{ type: "text", text: out }], isError: false }, "lead-1");
	assert.equal(kvGet("pr-owner:misterbrookt/phi#184", null), "lead-1");
	recordPrOwner({ toolName: "bash", input: { command: "gh pr create -R MisterBrookT/pi-x" }, content: [{ type: "text", text: "https://github.com/MisterBrookT/pi-x/pull/9" }], isError: false }, "worker-1", "lead-1");
	assert.equal(kvGet("pr-owner:misterbrookt/pi-x#9", null), "lead-1", "a worker ends soon; its lead owns the PR");
	kvSet("pr-owner:o/r#6", "worker-2"); // agent-config/bin/pr recorded the worker itself
	recordPrOwner({ toolName: "bash", input: { command: "~/workspace/agent-config/bin/pr --title t" }, content: [{ type: "text", text: "https://github.com/o/r/pull/6" }], isError: false }, "worker-2", "lead-2");
	assert.equal(kvGet("pr-owner:o/r#6", null), "lead-2", "the pr wrapper's worker id becomes its lead");
	recordPrOwner({ toolName: "bash", input: { command: "gh pr view 5" }, content: [{ type: "text", text: "https://github.com/o/r/pull/5" }], isError: false }, "x");
	recordPrOwner({ toolName: "bash", input: { command: "echo /pr && gh pr view 7" }, content: [{ type: "text", text: "https://github.com/o/r/pull/6" }], isError: false }, "x");
	assert.equal(kvGet("pr-owner:o/r#5", undefined), undefined, "only a command that opens a PR records it");
	assert.equal(kvGet("pr-owner:o/r#7", undefined), undefined, "arbitrary /pr text does not record it");
	recordPrOwner({ toolName: "bash", input: { command: "gh pr create" }, content: [{ type: "text", text: "https://github.com/MisterBrookT/phi/pull/184" }], isError: false }, "other");
	assert.equal(kvGet("pr-owner:misterbrookt/phi#184", null), "lead-1", "the first opener stays");
});

// phi 2026-12-26: a release whose check only ran out of time was told as "refused", to the PR's owner.
test("a late release is told once, as waiting, to no owner; a real failure of the same release later is new", async () => {
	const said = [], gh = async args => args[0] === "api" ? [{ number: 4 }] : [];
	const scan = (previous, refusal) => scanBuilds({ repos: ["o/phi"], previous, notify: async a => { said.push(a); }, now: 0, gh, owner: () => "s1", refusal });
	const late = { sha: "abc1", why: "tests ran out of time", at: 1, late: true };
	let state = await scan({}, late);
	state = await scan(state, { ...late, at: 2 });
	assert.deepEqual(said.map(a => [a.kind, a.owner, a.text]), [["late", undefined, "release abc1 is waiting, not refused: tests ran out of time. Tried again every hour."]]);
	await scan(state, { sha: "abc1", why: "tests red", at: 3 });
	assert.deepEqual(said.slice(1).map(a => [a.kind, a.owner, a.text]), [["refused", "s1", "o/phi#4 release abc1 refused: tests red"]]);
	const { makeNotify } = await import("../../plugins/health/builds.ts"), lines = [];
	mkdirSync(`${process.env.PHI_HOME}/config`, { recursive: true });
	writeFileSync(`${process.env.PHI_HOME}/config/owners.json`, '{"lead":"main"}');
	await makeNotify(async r => { lines.push(r.text); }, route)(said[0]);
	assert.doesNotMatch(lines[0], /no owner/, "nobody is missing: a late release has no owner");
});

test("the extension repo's part of a refused release is found under its old and its new name", async () => {
	for (const repo of ["o/pi-x", "o/pix"]) {
		const asked = [], gh = async args => { if (args[0] === "api") asked.push(args[1]); return []; };
		await scanBuilds({ repos: [repo], previous: {}, notify: async () => {}, now: 0, gh, owner: () => undefined, refusal: { sha: "abc1+personal-def2", why: "x", at: 1 } });
		assert.deepEqual(asked, [`repos/${repo}/commits/def2/pulls`]);
	}
});
