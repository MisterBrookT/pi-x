// @area health @speed commit
// brook 2026-12-19: "/health becomes one home with subviews, replacing /pulse ... /health dev: one table, one row per repo
// ... CI (last runs as dots, median and p90 duration, red count over 7 days, current state); PRs (opened-to-merged median,
// merged per day over 7 days); commits per day on main (7 days); nightly ...; main (red now, and since when: first red run
// after the last green on main) ... cached in phi.db ... so /health opens instantly from the cache and shows the cache's
// age ... /health mac: ... the top processes grouped by owning session or job ... It must name who is heavy, e.g.
// 'docapp (session): 20 processes (clang x18), CPU 3400%, 9.1 GB'. Unowned processes: grouped by command ... /health with
// no argument: a short summary of all four (one or two lines each, red first), with the subcommands named ... a hub route."
import "../helpers/hermetic.mjs";
import assert from "node:assert/strict";
import test from "node:test";

const { refreshDev, readDev } = await import("../../plugins/health/dev-store.ts");
const { repoStats, devSections, repoSections, phiNightly, devSummary } = await import("../../plugins/health/dev.ts");
const { groupProcs, groupLine, macSections, parsePsTree } = await import("../../plugins/health/mac.ts");
const { view, hostLine, claudeLine } = await import("../../plugins/health/home.ts");
const { healthHub, relay } = await import("../../plugins/health/hub.ts");
const { renderText, quantile } = await import("../../plugins/health/view.ts");

const NOW = Date.parse("2026-12-19T12:00:00Z"), H = 3600_000, D = 24 * H;
const iso = t => new Date(t).toISOString();
// canned `gh run list` JSON: newest first, like gh. Durations in minutes.
const run = (hAgo, min, conclusion, o = {}) => ({ workflowName: "ci", headBranch: "main", event: "push", status: "completed", conclusion, createdAt: iso(NOW - hAgo * H), startedAt: iso(NOW - hAgo * H), updatedAt: iso(NOW - hAgo * H + min * 60_000), ...o });
const runs = [
	run(1, 4, "failure"), run(3, 6, "failure"), run(5, 2, "success", { headBranch: "fix", event: "pull_request" }), run(6, 3, "failure", { headBranch: "x", event: "pull_request" }),
	run(10, 5, "success"), run(30, 10, "success"), run(50, 1, "success"), run(200, 99, "failure"),
	run(12, 30, "failure", { workflowName: "nightly" }),
];
const prs = [
	{ number: 3, title: "open one", state: "OPEN", createdAt: iso(NOW - 5 * H), mergedAt: null },
	{ number: 2, title: "b", state: "MERGED", createdAt: iso(NOW - 2 * D), mergedAt: iso(NOW - 2 * D + 2 * H) },
	{ number: 1, title: "a", state: "MERGED", createdAt: iso(NOW - 3 * D), mergedAt: iso(NOW - 3 * D + 4 * H) },
	{ number: 0, title: "old", state: "MERGED", createdAt: iso(NOW - 20 * D), mergedAt: iso(NOW - 19 * D) },
];
const commits = [1, 2, 3, 30, 100, 200, 400].map(h => ({ at: iso(NOW - h * H) }));
const data = { runs, prs, commits };

test("dev numbers from canned gh JSON: median, p90, red count, main red since, merged per day, commits per day, nightly", () => {
	const s = repoStats(data, NOW);
	assert.equal(quantile([4, 6, 2, 3, 5, 10, 1].map(m => m * 60_000), 0.9), 10 * 60_000);
	assert.equal(s.med, 4 * 60_000, "median of the 7 non-nightly runs in 7 days");
	assert.equal(s.p90, 10 * 60_000);
	assert.equal(s.red7, 3, "the 200 h old red and the nightly do not count");
	assert.equal(s.state, "red");
	assert.equal(s.mainRed, true);
	assert.equal(s.redSince, NOW - 3 * H, "the first red main run after the last green, PR runs ignored");
	assert.equal(s.prMerge, 2 * H, "nearest-rank median of 2 h and 4 h");
	assert.equal(s.mergedPerDay, 2 / 7);
	assert.equal(s.commitsPerDay, 5 / 7);
	assert.equal(s.nightly.ok, false); assert.equal(s.nightly.ms, 30 * 60_000);
	assert.equal(s.dots, "✗●●●✗●✗✗");
});

test("cache: refresh writes kv, /health dev reads it and shows its age; a failed fetch keeps the last data", async () => {
	const repos = [{ name: "phi", slug: "o/phi" }, { name: "kestrel", slug: "o/kestrel" }];
	await refreshDev(NOW - 7 * 60_000, repos, async () => data);
	let c = readDev();
	assert.equal(c.at, NOW - 7 * 60_000);
	const [sec] = devSections(c, NOW, repos);
	assert.match(sec.title, /cache 7\.0m ago/);
	assert.deepEqual(sec.table.rows[1].slice(0, 5), ["kestrel", "✗●●●✗●✗✗", "4.0m/10.0m", "3", "red"]);
	assert.match(sec.table.rows[1].at(-1), /^red since 3\.0h ago$/);
	await refreshDev(NOW, repos, async r => { if (r.name === "kestrel") throw new Error("gh: HTTP 502"); return data; });
	c = readDev();
	assert.equal(c.repos.kestrel.runs.length, runs.length, "kept"); assert.match(c.repos.kestrel.error, /502/);
	assert.match(renderText(devSections(c, NOW, repos)), /kestrel/);
});

test("phi's nightly: kv nightly plus the log's start line give time, duration and the failed tests; repo detail lists them", () => {
	const log = "[nightly 2026-12-18T20:00:43.981Z] testing origin/main abc in /tmp/x\n[nightly 2026-12-18T20:41:48.280Z] red: ...\n";
	const n = phiNightly({ ok: false, at: "2026-12-18T20:59:57.215Z", failures: [{ file: "tests/remote/a.test.mjs", name: "loads" }] }, log);
	assert.equal(n.ms, Date.parse("2026-12-18T20:59:57.215Z") - Date.parse("2026-12-18T20:00:43.981Z"));
	assert.deepEqual(n.failed, ["remote/a.test.mjs > loads"]);
	const text = renderText(repoSections("phi", { at: NOW, repos: { phi: { ...data, nightly: n } } }, NOW, [{ name: "phi", slug: "o/phi" }]));
	assert.match(text, /✗ remote\/a\.test\.mjs > loads/);
	assert.match(text, /commits\/day, 14 days: /);
	assert.match(text, /Open PRs \(1\)\n#\s+title\s+age\n3\s+open one\s+5\.0h/);
	assert.match(text, /2\s+b\s+2\.0h\s+1\.9d ago/);
});

test("mac: a fake job tree with 20 clang children is named heavy; an unowned process is grouped by command", () => {
	const ps = parsePsTree([
		"1 0 0.0 1000 launchd", "500 1 1.0 100000 node", "600 500 0.0 2000 zsh", "601 600 50.0 300000 make", "602 601 0.0 1000 sh",
		...Array.from({ length: 18 }, (_, i) => `${700 + i} 601 185.0 500000 /usr/bin/clang`),
		"900 1 30.0 800000 /Applications/Arc.app/Arc", "901 1 10.0 100000 Arc",
	].join("\n"));
	const owners = [{ pid: 500, kind: "session", name: "docapp" }, { pid: 600, kind: "job", name: "docapp: make" }];
	const g = groupProcs(ps, owners);
	assert.equal(groupLine(g[0]), "docapp: make (job): 21 processes (clang x18, zsh), CPU 3380%, 8.9 GB");
	assert.equal(groupLine(g.find(x => x.name === "Arc")), "Arc (command): 2 processes, CPU 40%, 0.9 GB");
	assert.equal(g.find(x => x.name === "docapp").procs, 1);
	const text = renderText(macSections({ load: [44, 30, 20], pressure: 2, swapUsed: 3 * 2 ** 20, swapTotal: 4 * 2 ** 20, ps, owners }, 10));
	assert.match(text, /load 44\.0 \/ 30\.0 \/ 20\.0/); assert.match(text, /memory pressure warn, swap 3\.0 GB of 4\.0 GB/);
	assert.match(text, /! docapp: make \(job\): 21 processes/);
});

// The repos come from config knobs.dev.repos (the public default is phi and pi-x).
const src = (o = {}) => ({ repos: () => [{ name: "phi", slug: "o/phi" }, { name: "kestrel", slug: "o/kestrel" }], dev: () => ({ at: NOW - 5 * 60_000, repos: { kestrel: data } }), mac: () => ({ load: [3, 2, 1], pressure: 1, swapUsed: 0, swapTotal: 0, ps: [{ pid: 9, ppid: 1, cpu: 50, rssKb: 1024, comm: "node" }], owners: [] }), agents: () => ["Agent time"], sessions: () => ["Sessions, last 24 h (ok = agent >= 60%)", "session wall agent wait run verdict", "pp-health          1.0h    80%  10%  10%  ok"], cores: 8, ...o });

test("summary: one line per part, red first, subcommands named", () => {
	const [s] = view("", src(), NOW);
	assert.equal(s.lines[0], "✗ dev: kestrel main red 3.0h ago, kestrel nightly red");
	assert.match(s.lines[1], /^- agents: 1 sessions in 24 h, 0 under 60% agent time$/);
	assert.match(s.lines[2], /^- mac: load 3\.0, memory normal; heaviest node \(command\)/);
	assert.match(s.lines.at(-1), /\/health dev \| \/health <repo> \(.*kestrel.*\) \| \/health agents .* \| \/health mac/);
});

test("hub route: GET /api/health[/view[/args]] answers the same sections as JSON; the relay forwards only those GETs", async () => {
	const h = healthHub(args => view(args, src(), NOW))({});
	const r = await h.route("GET", "/api/health/dev", async () => ({}));
	assert.equal(r.status, 200);
	assert.equal(r.body.view, "dev");
	assert.deepEqual(r.body.sections, view("dev", src(), NOW));
	assert.equal(r.body.sections[0].table.rows.find(x => x[0] === "kestrel")[4], "red");
	assert.equal((await h.route("GET", "/api/health", async () => ({}))).body.sections[0].title, "Health");
	assert.equal(await h.route("POST", "/api/health/dev", async () => ({})), undefined);
	assert.ok(relay("/api/health/kestrel", "GET")); assert.ok(!relay("/api/health/dev", "POST")); assert.ok(!relay("/api/healthz", "GET"));
	assert.equal(devSummary(undefined, NOW).text, "dev: no data yet");
});

// brook 12-20 (via tools): the terminal host ran an older build than live for half an hour, unseen. Rule: /health's summary has
// one red line when the host's release differs from live, and none when they match (or no host runs).
test("summary: one red line when the terminal host runs an older build than live, none otherwise", () => {
	const [s] = view("", { ...src(), host: () => ({ running: "ff290aed3c7b+personal-a79aff5a", live: "78b8dd41e42a+personal-6c9c9eab" }) }, NOW);
	assert.ok(s.lines.includes("✗ terminal host: on ff290aed3c7b+personal-a79aff5a, live is 78b8dd41e42a+personal-6c9c9eab (swaps when no tab is open)"));
	assert.equal(hostLine({ running: "a", live: "a" }), undefined);
	assert.equal(hostLine({ live: "a" }), undefined);
	const [same] = view("", { ...src(), host: () => ({ running: "a", live: "a" }) }, NOW);
	assert.ok(!same.lines.some(l => l.includes("terminal host")));
});

// brook 11-12: Fable 5.2 failed with 400 claude_code_version_too_old: phi-anthropic named an older Claude Code than the servers
// took. OVER-TESTS.md row 6 (2026-12-25): a test of the Mac's own `claude` went red on every CLI update; it is a warning now.
test("summary: a red line when the installed claude is newer than the version phi-anthropic sends, none otherwise", () => {
	const line = "✗ claude is 2.1.330, phi-anthropic says 2.1.322: requests may fail with 400 claude_code_version_too_old; raise claudeCodeVersion in plugins/phi-anthropic/fingerprint.ts";
	assert.ok(view("", src({ claude: () => ({ installed: "2.1.330", sent: "2.1.322" }) }), NOW)[0].lines.includes(line));
	for (const [installed, sent] of [["2.1.322", "2.1.322"], ["2.1.99", "2.1.322"], ["2.1.322", "2.2.0"], [undefined, "2.1.322"]]) assert.equal(claudeLine({ installed, sent }), undefined, `${installed} ${sent}`);
	assert.ok(claudeLine({ installed: "2.10.0", sent: "2.9.9" }), "compared as numbers");
	assert.ok(!view("", src({ claude: () => { throw new Error("x"); } }), NOW)[0].lines.some(l => l.includes("claude")));
});
