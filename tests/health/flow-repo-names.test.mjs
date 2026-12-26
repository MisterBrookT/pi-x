// @area health @speed commit
// brook 2026-12-26: this repo becomes `pix` on GitHub. The config, the owners list and the saved nights change by hand, not in the
// same second, so either name must work in each of them, and an issue opened as "pi-x: <file>" stays that file's issue.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const home = process.env.PHI_HOME = mkdtempSync(join(tmpdir(), "repo-names-"));
mkdirSync(join(home, "config"));
const { readOwners, repoOwner } = await import("../../plugins/health/owners.ts");
const { planTasks } = await import("../../plugins/health/issue-tasks.ts");
const { assignTask, nightSources, trackNightly } = await import("../../plugins/health/nightly-issues.ts");
const { buildsRun } = await import("../../plugins/health/builds.ts");
const NAMES = ["pi-x", "pix"], FILE = "tests/a.test.mjs";
const owners = name => { writeFileSync(join(home, "config/owners.json"), JSON.stringify({ lead: "main", repos: { [name]: "x-dev" } })); return readOwners(); };
const night = (day, breaks) => ({ ok: !breaks.length, at: `2026-12-${day}T20:00:00.000Z`, sha: "abc1234def", files: 9, breaks, flaky: [], known: [], problem: "", url: "https://gh/1", handout: breaks });
const mac = { ok: false, at: "2026-12-26T21:00:00.000Z", text: "package personal (abc) broke", packages: [{ name: "personal", code: 1, breaks: [FILE] }], handout: [{ repo: "personal", file: FILE, kind: "break" }] };

test("the owner is found whichever name the list and the asker use", () => {
	for (const listed of NAMES) for (const asked of NAMES) {
		const o = owners(listed), issue = { number: 1, title: "t", labels: ["ready"], createdAt: "2026-12-26" };
		assert.equal(repoOwner(o, asked), "x-dev");
		assert.deepEqual(planTasks([{ name: asked, slug: `o/${asked}`, issues: [issue] }], o, {}).send.map(t => t.to), ["x-dev"]);
	}
});

test("the build scan takes the repo from the config under either name", async () => {
	for (const name of NAMES) {
		writeFileSync(join(home, "config.json"), JSON.stringify({ knobs: { dev: { repos: [{ name, slug: `o/${name}` }, { name: "other", slug: "o/other" }] } } }));
		let scanned; await buildsRun({ everyMs: 0, scan: async ({ repos }) => { scanned = repos; return {}; } });
		assert.deepEqual(scanned, [`o/${name}`]);
	}
});

test("a night is read under either name, and phi's Mac night leaves this repo's part out", async () => {
	for (const name of NAMES) {
		const s = nightSources([{ name, slug: `o/${name}` }], () => night(26, [FILE]), mac), own = s.find(x => x.source);
		assert.deepEqual([own.night.failures[0].file, s.find(x => !x.source).night.packages], [`pix: ${FILE}`, []]);
		const sent = [], [h] = own.night.handout;
		await assignTask({ ...h, title: `pix: ${FILE}`, issue: 1, day: "d" }, { issues: "o/issues", owners: owners("pi-x"), prSession: async () => undefined, deliver: async r => { sent.push(r); } });
		assert.equal(sent[0].to, "x-dev"); assert.match(sent[0].text, /node scripts\/test\.mjs --browser tests\/a/);
	}
});

test("an issue and a saved row under the old title are the same issue after the rename", async () => {
	let state = [{ file: `pi-x: ${FILE}`, issue: 162, nights: [night(25, []).at], written: night(25, []).at, since: night(25, []).at }];
	const calls = [], { night: n } = nightSources([{ name: "pix", slug: "o/pix" }], () => night(26, [FILE]))[0];
	const io = { repo: () => "o/issues", nightly: () => n, done: () => "", markDone() {}, begun: () => "", markBegun() {}, log: m => assert.fail(m), load: () => state, save: s => { state = s; },
		openIssues: async () => [{ number: 162, title: `pi-x: ${FILE}`, body: "" }], upsert: async u => { calls.push([u.issue, u.reopen]); return u.issue; }, assign: async () => {}, stillOpen: async () => {} };
	assert.equal(await trackNightly(io, "o/pix"), true);
	assert.deepEqual(calls, [[162, undefined]], "a comment on the open issue, no second one");
	assert.deepEqual(state.map(r => [r.file, r.issue, r.nights.length, r.since]), [[`pix: ${FILE}`, 162, 2, night(25, []).at]]);
});
