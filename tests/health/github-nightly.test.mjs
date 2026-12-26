// @area health @speed commit
// brook 2026-12-26: "Move pi-x's nightly full test suite from the Mac to a scheduled GitHub workflow"; the alerts stay on the
// Mac. The health runner reads each repo's newest night from GitHub. Rule: a night that gave no result is red, a GitHub or
// network error is not, and nothing is told twice while phi's Mac night still runs this suite too.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const { githubLate, githubNight, readGithubNight } = await import("../../plugins/health/github-nightly.ts");
const { nightlyIssueUpdates, nightSources, taskText, trackNightly } = await import("../../plugins/health/nightly-issues.ts");
const { applyResults, checkLate, checkNights } = await import("../../plugins/health/runner.ts");
const { nightlyOf } = await import("../../plugins/health/dev-store.ts");
const { repoSections } = await import("../../plugins/health/dev.ts");
const { renderText } = await import("../../plugins/health/view.ts");
const { kvSet } = await import("../../plugins/shared/phidb.ts");

const H = 3_600_000, START = Date.parse("2026-12-26T19:43:00Z"), A = "tests/a.test.mjs", B = "tests/b.test.mjs", C = "tests/c.test.mjs";
const result = (o = {}) => ({ sha: "abc1234def", at: "2026-12-26T20:00:00.000Z", ok: !(o.breaks?.length || o.problem), files: 300, breaks: [], flaky: [], known: [], problem: "", ...o });
let n = 0;
/** A repo on a fake GitHub: `runs` newest first, `night` = its newest artifact (undefined: none). */
function hub(over = {}) {
	const h = { slug: `o/Repo${n++}`, now: START + H, runs: [], night: undefined, fail: undefined, downloads: 0, dirs: [], ...over };
	h.run = (id, o = {}) => { h.runs.unshift({ databaseId: id, attempt: 1, status: "completed", conclusion: "success", startedAt: new Date(START).toISOString(), updatedAt: new Date(START + 600_000).toISOString(), url: `https://gh/runs/${id}`, ...o }); };
	h.gh = async a => {
		if (h.fail) throw new Error(h.fail);
		if (a[0] === "api") return a[1].endsWith("nightly.yml") ? `${new Date(START - 2 * H).toISOString()}\n` : "trunk\n";
		if (a.includes("--event")) return JSON.stringify(h.runs.filter(r => r.event === "schedule").slice(0, 1));
		if (a[1] === "list") { assert.equal(a[a.indexOf("--branch") + 1], "trunk"); return JSON.stringify(h.runs); }
		h.downloads++; const dir = a[a.indexOf("-D") + 1]; h.dirs.push(dir);
		if (h.night === undefined) throw new Error("Command failed: gh run download\nno artifact matches any of the names or patterns provided");
		writeFileSync(join(dir, "nightly.json"), typeof h.night === "string" ? h.night : JSON.stringify(h.night)); return "";
	};
	h.read = () => readGithubNight(h.slug, h.now, h.gh);
	return h;
}

test("a green night is read, saved and downloaded once; its folder is removed", async () => {
	const h = hub({ night: result() }); h.run(1);
	const g = await h.read(); await h.read();
	assert.deepEqual([g.ok, g.files, g.url, g.ms, g.problem], [true, 300, "https://gh/runs/1", 600_000, ""]);
	assert.equal(h.downloads, 1); assert.ok(!existsSync(h.dirs[0]));
	assert.deepEqual(githubNight(h.slug.toUpperCase()), g, "saved under the lowercase name");
	h.run(2, { status: "in_progress", conclusion: "" }); assert.equal((await h.read()).url, "https://gh/runs/1", "a run still going changes nothing");
	h.runs[1].attempt = 2; await h.read(); assert.equal(h.downloads, 2, "a rerun is a new result");
});

test("a red night: at most 2 breaks are handed out, none twice while it stays broken", async () => {
	const h = hub({ night: result({ breaks: [A, B, C] }) }); h.run(1);
	assert.deepEqual((await h.read()).handout, [A, B]);
	h.run(2); assert.deepEqual((await h.read()).handout, [C]);
	h.night = result({ breaks: [C], problem: "own-1 ended without a result" }); h.run(3); assert.deepEqual((await h.read()).handout, []);
	h.night = result({ breaks: [A, C] }); h.run(4); assert.deepEqual((await h.read()).handout, [], "a night with a part missing forgets nothing");
	h.night = result(); h.run(5); await h.read();
	h.night = result({ breaks: [A] }); h.run(6); assert.deepEqual((await h.read()).handout, [A], "green in between: a new break");
});

test("a completed run without the artifact, or with a broken one, is red and says so", async () => {
	const h = hub({ night: result() }); h.run(1); await h.read();
	h.night = undefined; h.run(2, { conclusion: "startup_failure" }); let g = await h.read();
	assert.deepEqual([g.ok, g.breaks], [false, []]); assert.match(g.problem, /ended startup_failure without a result/);
	await h.read(); assert.equal(h.downloads, 2, "asked once");
	h.night = "{"; h.run(3); g = await h.read(); assert.match(g.problem, /nightly\.json cannot be read/);
});

// tools 2026-12-26: "Only scheduled runs reset the 26 h": GitHub had never started the schedule, and runs by hand hid it.
// phi 2026-12-26: its first scheduled run started about 4 h late. On time one night and 4 h late the next is 28 h, and no fault.
test("a schedule that started nothing for 32 h is told, a night 4 h late is not; a run by hand neither resets it nor loses its own result", async () => {
	const h = hub({ night: result({ breaks: [A] }) }); h.run(1, { event: "workflow_dispatch" }); await h.read();
	assert.equal(githubLate(h.slug), undefined, "never ran, but the workflow is new");
	h.now = START + 30.1 * H; h.run(2, { event: "workflow_dispatch", startedAt: new Date(h.now).toISOString() });
	const g = await h.read(); assert.match(githubLate(h.slug), /has never started a run \(workflow made 2026-12-26T17:43/);
	assert.deepEqual([g.breaks, g.problem, g.url], [[A], "", "https://gh/runs/2"], "the night itself stays as it was");
	h.run(3, { event: "schedule", startedAt: new Date(h.now).toISOString() }); await h.read(); assert.equal(githubLate(h.slug), undefined);
	h.now += 28 * H; await h.read(); assert.equal(githubLate(h.slug), undefined, "28 h: a late start");
	h.now += 20 * H; await h.read(); const late = githubLate(h.slug); assert.match(late, /no scheduled nightly run has started since/, "48 h: a missed night");
	h.fail = "network"; await h.read(); assert.equal(githubLate(h.slug), late, "an error changes nothing");
});

test("a late schedule goes to the repo's own owner, once a day; its end sends 'fixed'; /health shows it", async () => {
	const repos = [{ name: "phi", slug: "o/phi" }, { name: "pi-x", slug: "o/pi-x" }], sent = [], owners = () => ({ lead: "main", repos: { phi: "phi-dev", "pi-x": "x-dev" }, checks: { nightly: "phi-dev" }, asks: {}, skip: [], atOnce: 1 });
	await applyResults(checkLate(repos, slug => slug === "o/pi-x" ? "no run" : undefined), async r => { sent.push(r); }, owners);
	assert.deepEqual(sent.map(r => [r.to, r.key, r.text, r.fixed, r.daily]), [["phi-dev", "nightly-late:phi", "", true, true], ["x-dev", "nightly-late:pi-x", "pi-x: no run", undefined, true]]);
	const d = nightlyOf(REPOS[1], () => github(), REPOS, () => "no run"); assert.deepEqual([d.ok, d.problem], [false, "no run"]);
});

// kairos has a nightly.yml of its own, about something else, with another artifact (seen 2026-12-26).
test("no workflow, no run yet, or another kind of nightly.yml: no result, however old", async () => {
	const none = hub({ fail: "HTTP 404: workflow nightly.yml not found on the default branch" }); assert.equal(await none.read(), undefined);
	const empty = hub(); assert.equal(await empty.read(), undefined);
	const other = hub({ now: START + 100 * H }); other.run(1, { conclusion: "failure" });
	assert.equal(await other.read(), undefined); assert.equal(await other.read(), undefined); assert.equal(other.downloads, 1);
});

test("a gh or network error keeps the last night and is no red", async () => {
	const h = hub({ night: result({ breaks: [A] }) }); h.run(1); const g = await h.read();
	h.fail = "error connecting to api.github.com"; h.now += 100 * H; assert.deepEqual(await h.read(), g);
	const fresh = hub({ fail: "HTTP 502" }); assert.equal(await fresh.read(), undefined);
	const cut = hub({ night: result() }); cut.run(1); const { gh } = cut; cut.gh = async a => { if (a[1] === "download") throw new Error("connection reset"); return gh(a); };
	assert.equal(await cut.read(), undefined); cut.gh = gh; assert.equal((await cut.read()).ok, true, "the download is tried again");
});

const REPOS = [{ name: "phi", slug: "o/phi" }, { name: "pi-x", slug: "o/pi-x" }];
const github = o => ({ ...result(o), url: "https://gh/runs/7", handout: o?.breaks ?? [] });
const macNight = { ok: false, at: "2026-12-26T21:00:00.000Z", text: `package personal (abc) broke on base def: ${A}; rerun: cd <its checkout> && node scripts/test.mjs`, packages: [{ name: "personal", code: 1, failed: [A], breaks: [A] }], handout: [{ repo: "personal", file: A, kind: "break" }], handed: [] };
const sources = (gh, mac = macNight) => nightSources(REPOS, slug => gh[slug], mac);

// 2026-12-26, phi #306: both repos write exactly this nightly.json. The run itself fails on a red night and still has the artifact.
const PHI_BREAKS = '{"sha":"0123456789abcdef0123456789abcdef01234567","at":"2026-12-26T20:10:00.000Z","ok":false,"files":812,"breaks":["tests/a.test.mjs"],"flaky":["tests/b.test.mjs"],"known":[{"file":"tests/c.test.mjs","at":"2026-12-20"}],"problem":""}';
const PHI_PROBLEM = '{"sha":"0123456789abcdef0123456789abcdef01234567","at":"2026-12-26T20:10:00.000Z","ok":false,"files":812,"breaks":[],"flaky":[],"known":[],"problem":"coverage 79.1% is under the floor of 80%"}';
test("phi's nightly.json: red by breaks gives issues and no alert; red by a problem only gives the alert and no issue", async () => {
	for (const [json, files, fail] of [[PHI_BREAKS, [A], undefined], [PHI_PROBLEM, [], "nightly: phi: coverage 79.1% is under the floor of 80%, https://gh/runs/1"]]) {
		const h = hub({ night: json }); h.run(1, { conclusion: "failure" }); const g = await h.read();
		for (const [k, v] of Object.entries(JSON.parse(json))) assert.deepEqual(g[k], v, k);
		const s = nightSources([{ name: "phi", slug: h.slug }], githubNight, macNight); assert.deepEqual(s.map(x => x.source), [h.slug]);
		assert.deepEqual([nightlyIssueUpdates(s[0].night).files.map(f => f.file), s[0].night.handout.map(x => x.file), checkNights(s).fail], [files, files, fail]);
	}
});

test("no double report: with a GitHub night for pi-x its part of the Mac row is ignored; phi's own part stays", () => {
	assert.deepEqual(sources({}), [{ source: "", night: macNight }], "nothing on GitHub: the row as it is");
	const s = sources({ "o/pi-x": github({ breaks: [A] }) }), mac = s.find(x => !x.source).night;
	assert.deepEqual([mac.ok, mac.text, mac.packages, mac.handout], [true, "", [], []]);
	assert.deepEqual(s.map(x => x.source), ["o/pi-x", ""]);
	const both = sources({ "o/pi-x": github() }, { ...macNight, text: `main broke: x; ${macNight.text}`, failures: [{ file: B, name: "case" }] }).find(x => !x.source).night;
	assert.deepEqual([both.ok, both.text, both.failures.length], [false, "main broke: x", 1]);
	assert.deepEqual(sources({ "o/phi": github(), "o/pi-x": github() }).map(x => x.source), ["o/phi", "o/pi-x"], "phi has moved: its row is not read");
});

test("both nights are tracked, each once: pi-x's break gets one issue and one task, culprit unknown", async () => {
	const created = [], tasks = [], open = [], io = { repo: () => "o/issues", openIssues: async () => structuredClone(open), log: m => assert.fail(m), stillOpen: async () => {},
		upsert: async u => { created.push([u.file, u.body]); open.push({ number: created.length, title: u.file, body: u.body }); return created.length; }, assign: async h => { tasks.push(h); } };
	const s = sources({ "o/pi-x": github({ breaks: [A] }) }, { ...macNight, text: `main broke: x; ${macNight.text}`, failures: [{ file: B, name: "case" }] });
	const tick = async () => { const did = []; for (const x of s) did.push(await trackNightly({ ...io, nightly: () => x.night }, x.source)); return did; };
	assert.deepEqual(await tick(), [true, true]); assert.deepEqual(await tick(), [false, false], "neither night's done mark overwrites the other's");
	assert.deepEqual(created.map(c => c[0]), [`pix: ${A}`, B]); assert.match(created[0][1], /red at abc1234; the output is in https:\/\/gh\/runs\/7/);
	assert.deepEqual(tasks.map(t => [t.repo, t.title]), [["pi-x", `pix: ${A}`]]);
	assert.match(taskText(tasks[0], "o/issues", ""), /culprit: unknown\..*Rerun: node scripts\/test\.mjs --browser tests\/a/);
});

// tools 2026-12-27: "The nightly's new seed must be in nightly.json and in the issue, so a red night can be replayed."
test("a GitHub night says its repo ran to the end, unless it had a problem", () => {
	const whole = o => sources({ "o/pi-x": github(o) }).find(x => x.source).night.whole;
	assert.deepEqual([whole(), whole({ breaks: [A] }), whole({ problem: "own-1 ended without a result" })], [["pi-x"], ["pi-x"], []]);
});

test("the issue of a red file names the seed the property tests ran with; a night without one says nothing", async () => {
	const h = hub({ night: result({ breaks: [A], seed: 7 }) }); h.run(1); await h.read();
	const body = night => nightlyIssueUpdates(night).files[0].body, of = o => sources({ "o/pi-x": github(o) }).find(x => x.source).night;
	assert.match(body(nightSources([{ name: "pi-x", slug: h.slug }], githubNight)[0].night), /PHI_FC_SEED=7\b/);
	assert.doesNotMatch(body(of({ breaks: [A] })), /SEED/);
});

test("the alert: a problem of any night, with its run's URL, also beside breaks; breaks alone have issues; all green closes it", () => {
	const phiGreen = { ok: true, at: "2026-12-26T21:00:00.000Z" }, check = o => checkNights(sources({ "o/pi-x": github(o) }, phiGreen));
	const r = check({ problem: "own-1 ended without a result", breaks: [A] });
	assert.equal(r.fail, "nightly: pi-x: own-1 ended without a result, https://gh/runs/7"); assert.equal(r.run, "2026-12-26T20:00:00.000Z");
	assert.deepEqual(check({ breaks: [A] }), { skip: true }); assert.deepEqual(check(), {}); assert.deepEqual(checkNights([]), { skip: true });
});

test("/health dev shows the GitHub night, for phi else the Mac row", () => {
	const at = Date.parse("2026-12-26T20:00:00Z"); kvSet("nightly", { ok: true, at: "2026-12-26T21:00:00.000Z" });
	assert.equal(nightlyOf(REPOS[0], () => undefined).ok, true); assert.equal(nightlyOf(REPOS[1], () => undefined), undefined);
	const d = nightlyOf(REPOS[1], () => ({ ...github({ breaks: [A], problem: "mac ran 0 files" }), ms: 60_000 }));
	assert.deepEqual(d, { at, ok: false, ms: 60_000, failed: ["a.test.mjs"], problem: "mac ran 0 files" });
	const text = renderText(repoSections("pi-x", { at, repos: { "pi-x": { runs: [], prs: [], commits: [], nightly: d } } }, at + H, REPOS));
	assert.match(text, /red 60\.0m ago/); assert.match(text, /✗ mac ran 0 files/); assert.match(text, /✗ a\.test\.mjs/);
});
