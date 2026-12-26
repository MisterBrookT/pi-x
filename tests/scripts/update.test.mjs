// @area tools @speed commit
// tools 2026-12-25: pi-x updates and goes back without phi. Rule: a build or check that fails switches nothing, going back needs only
// Node, and a version a session still uses is never deleted (when that is not known, nothing is).
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { backTarget, prune, renewHub, restartDaemon, sessionsOf, update, withLock } from "../../scripts/update.mjs";

const script = new URL("../../scripts/update.mjs", import.meta.url).pathname;
function setup() {
	const base = realpathSync(mkdtempSync(join(tmpdir(), "pix-update-"))), repo = join(base, "repo"), home = join(base, "pix");
	const git = (...a) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", ...a], { encoding: "utf8" }).trim();
	mkdirSync(repo); git("init", "-q", "-b", "main");
	const commit = (n, lock = "a") => { writeFileSync(join(repo, "v.txt"), String(n)); writeFileSync(join(repo, "package-lock.json"), lock); git("add", "."); git("commit", "-qm", `v${n}`); return git("rev-parse", "HEAD").slice(0, 12); };
	const o = { repo, install: dir => mkdirSync(join(dir, "node_modules")), check: async () => {}, restartDaemon: () => undefined };
	return { base, home, commit, o, live: () => basename(readlinkSync(join(home, "live"))), kept: () => readdirSync(join(home, "releases")).sort(), deps: () => existsSync(join(home, "deps")) ? readdirSync(join(home, "deps")) : [] };
}
const back = (home, ...a) => spawnSync(process.execPath, [script, "--back", ...a], { encoding: "utf8", env: { HOME: home, PIX_HOME: home, PATH: "/nowhere" } });

test("update switches to the new version; --back returns with no Pi, npm or git on the PATH, once", async () => {
	const t = setup(), v1 = t.commit(1); await update(t.home, undefined, t.o);
	const v2 = t.commit(2); await update(t.home, undefined, t.o); assert.equal(t.live(), v2);
	const r = back(t.home); assert.equal(r.status, 0, r.stderr); assert.equal(t.live(), v1);
	const again = back(t.home); assert.equal(again.status, 1); assert.match(again.stderr, /nothing was switched: no version before/); assert.equal(t.live(), v1);
	assert.equal(back(t.home, v2).status, 0); assert.equal(t.live(), v2, "a kept version by name");
});

test("a cut install and a failed check switch nothing and leave no folder", async () => {
	const t = setup(), v1 = t.commit(1); await update(t.home, undefined, t.o); t.commit(2, "b");
	await assert.rejects(update(t.home, undefined, { ...t.o, install: () => { throw new Error("npm was cut"); } }), /npm was cut/);
	await assert.rejects(update(t.home, undefined, { ...t.o, check: async () => { throw new Error("no answer"); } }), /no answer/);
	assert.equal(t.live(), v1); assert.deepEqual(t.kept(), [v1]);
});

test("old versions go, except one a session uses; an unreadable record keeps them all", async () => {
	const t = setup(), all = [];
	mkdirSync(join(t.home, "run"), { recursive: true });
	const record = v => writeFileSync(join(t.home, "run", `${process.pid}.json`), v);
	for (let n = 1; n <= 5; n++) { all.push(t.commit(n)); if (n === 2) record(JSON.stringify({ pid: process.pid, root: join(t.home, "releases", all[0]), name: "s" })); await update(t.home, undefined, t.o); }
	assert.deepEqual(t.kept(), [all[0], ...all.slice(2)].sort());
	assert.deepEqual(sessionsOf(t.home).map(s => s.name), ["s"]);
	record("{"); assert.deepEqual(prune(t.home), []);
	rmSync(join(t.home, "run"), { recursive: true }); assert.deepEqual(prune(t.home).map(d => basename(d)), [all[0]]);
});

// 2026-12-26: a node_modules per version stayed in the memory of every session that reloaded in place.
test("versions with the same package-lock.json share one node_modules; it goes with the last version that links to it", async () => {
	const t = setup(), installs = [], o = { ...t.o, install: dir => { installs.push(dir); t.o.install(dir); } }, real = v => realpathSync(join(t.home, "releases", v, "node_modules"));
	const v1 = t.commit(1); await update(t.home, undefined, o); const v2 = t.commit(2); await update(t.home, undefined, o);
	assert.equal(real(v1), real(v2)); assert.equal(installs.length, 1);
	mkdirSync(join(t.home, "run")); writeFileSync(join(t.home, "run", `${process.pid}.json`), JSON.stringify({ pid: process.pid, root: join(t.home, "releases", v1), name: "s" }));
	const old = real(v1); for (let n = 3; n <= 6; n++) { t.commit(n, "b"); await update(t.home, undefined, o); }
	assert.equal(installs.length, 2); assert.ok(!t.kept().includes(v2)); assert.ok(existsSync(old), "a session still runs v1"); assert.equal(t.deps().length, 2);
	rmSync(join(t.home, "run"), { recursive: true }); t.commit(7, "b"); await update(t.home, undefined, o);
	assert.ok(!existsSync(old)); assert.equal(t.deps().length, 1); assert.ok(existsSync(real(t.live())));
});

test("half-installed dependencies are never used, and go", async () => {
	const t = setup(), half = dir => { mkdirSync(join(dir, "node_modules")); throw new Error("npm was cut"); }; t.commit(1);
	await assert.rejects(update(t.home, undefined, { ...t.o, install: half }), /npm was cut/); assert.deepEqual(t.deps(), []);
	await update(t.home, undefined, t.o); const [good] = t.deps();
	// A Mac that went off in the middle leaves the folder itself: another lock's, so its own update does not meet it.
	mkdirSync(join(t.home, "deps/0123.building-1/node_modules"), { recursive: true }); t.commit(2); await update(t.home, undefined, t.o);
	assert.deepEqual(t.deps(), [good]);
	// New dependencies that fail the check are installed again the next time.
	t.commit(3, "b"); await assert.rejects(update(t.home, undefined, { ...t.o, check: async () => { throw new Error("no answer"); } }), /no answer/); assert.deepEqual(t.deps(), [good]);
});

test("--back works to a version with a node_modules of its own, and not to one whose dependencies are gone", async () => {
	const t = setup(), v1 = t.commit(1); await update(t.home, undefined, t.o); const own = join(t.home, "releases", v1, "node_modules");
	rmSync(own); mkdirSync(own); // as built before 2026-12-26
	const v2 = t.commit(2, "b"); await update(t.home, undefined, t.o); assert.equal(back(t.home).status, 0); assert.equal(t.live(), v1);
	rmSync(join(t.home, "deps"), { recursive: true }); assert.match(back(t.home, v2).stderr, /is not kept/); assert.equal(t.live(), v1);
});

test("two updates never run at once; a lock left by a dead process is taken over", async () => {
	const t = setup(); await withLock(t.home, () => assert.rejects(async () => withLock(t.home, () => {}), /another update is running/));
	writeFileSync(join(t.home, "update.lock"), "999999"); await withLock(t.home, () => {}); assert.ok(!existsSync(join(t.home, "update.lock")));
});

test("the 4u service is restarted only when it runs from this link", () => {
	const t = setup(), plist = join(t.base, "x.plist"), calls = [], spawn = (...a) => { calls.push(a); return { status: 0 }; };
	assert.equal(restartDaemon(t.home, { plist, spawn }), undefined);
	writeFileSync(plist, "/Users/x/.phi/live/personal/a.ts"); assert.equal(restartDaemon(t.home, { plist, spawn }), undefined); assert.equal(calls.length, 0);
	writeFileSync(plist, `${t.home}/live/a.ts`); assert.match(restartDaemon(t.home, { plist, spawn }), /restarted/); assert.ok(calls.some(c => c[1][0] === "kickstart"));
});

test("a kickstart that runs out of time but did restart the 4u service is no failure; one that did not restart is", () => {
	const t = setup(), plist = join(t.base, "x.plist"); writeFileSync(plist, `${t.home}/live/a.ts`);
	// The new process shows up only a few looks after kickstart gave up (seen twice on 2026-12-25).
	const world = (after, late = 3) => { let pid = "11", looks = 0; return (_c, a) => a[0] === "print" ? { status: 0, stdout: `\tpid = ${++looks > late && after ? after : pid}\n` } : { status: null, error: new Error("spawnSync launchctl ETIMEDOUT") }; };
	const sleep = () => {};
	assert.equal(restartDaemon(t.home, { plist, spawn: world("12"), sleep }), "4u service restarted (slowly)");
	assert.match(restartDaemon(t.home, { plist, spawn: world(undefined), sleep }), /NOT restarted: spawnSync launchctl ETIMEDOUT/);
});

// tools 2026-12-26: with pi-* names in the config, a version from before the rename has no Claude or Codex model in scope.
test("--back refuses a version that lacks a provider the config names, prints the command, and goes once it ran", async () => {
	const t = setup(), agent = join(t.home, ".pi/agent"), settings = join(agent, "settings.json"), roles = join(t.home, ".phi/models.yaml"), real = join(t.base, "models.yaml");
	const both = async () => ["phi-anthropic", "pi-anthropic", "pi-codex", "phi-codex"];
	const v1 = t.commit(1); await update(t.home, undefined, t.o); // no record, as built before this rule
	const v2 = t.commit(2); await update(t.home, undefined, { ...t.o, check: async () => ["phi-anthropic", "phi-codex", "pi-codex"] });
	const v3 = t.commit(3); await update(t.home, undefined, { ...t.o, check: both });
	mkdirSync(agent, { recursive: true }); mkdirSync(join(t.home, ".phi")); symlinkSync(real, roles);
	const phi = ['{ "defaultProvider": "phi-anthropic", "enabledModels": ["phi-codex/sol:high"] }', "# not pi-auto/auto\ndesk:\n  - phi-anthropic/opus:medium\n"];
	const pi = phi.map(x => x.replace(/phi-(anthropic|codex)/g, "pi-$1")), set = ([a, b]) => { writeFileSync(settings, a); writeFileSync(real, b); };
	set(pi);
	for (const v of [v1, v2]) { const r = back(t.home, v); assert.equal(r.status, 1); assert.match(r.stderr, /does not know pi-anthropic/); assert.equal(t.live(), v3); }
	const command = /First: node (\S+) phi --write/.exec(back(t.home, v1).stderr);
	const r = spawnSync(process.execPath, [command[1], "phi", "--write"], { encoding: "utf8", env: { HOME: t.home, PATH: "/nowhere" } }); assert.equal(r.status, 0, r.stderr);
	assert.deepEqual([readFileSync(settings, "utf8"), readFileSync(roles, "utf8")], phi); assert.equal(readlinkSync(roles), real, "the link stays a link");
	assert.equal(back(t.home, v1).status, 0); assert.equal(t.live(), v1);
	set(pi); assert.equal(back(t.home, v3).status, 0, "a version that knows them"); assert.equal(t.live(), v3);
	set(["{ broken", pi[1].replace("pi-anthropic", "phi-anthropic")]); assert.equal(back(t.home, v2).status, 0, "a broken config does not stop going back");
});

test("--back refuses a version that is not kept", () => { assert.throws(() => backTarget(setup().home, "abc"), /is not kept/); });

test("a home reached through a link: the version in use is still recognised", async () => {
	const t = setup(), link = join(t.base, "linked"); mkdirSync(t.home); symlinkSync(t.home, link);
	const first = t.commit(1); await update(link, undefined, t.o);
	mkdirSync(join(t.home, "run")); writeFileSync(join(t.home, "run", `${process.pid}.json`), JSON.stringify({ pid: process.pid, root: join(t.home, "releases", first), name: "s" }));
	for (let n = 2; n <= 5; n++) { t.commit(n); await update(link, undefined, t.o); }
	assert.ok(t.kept().includes(first));
});

test("called through a link, as ~/.pix/live is one, it still runs", () => {
	const t = setup(), link = join(t.base, "live"); symlinkSync(new URL("../..", import.meta.url).pathname, link);
	const r = spawnSync(process.execPath, [join(link, "scripts/update.mjs"), "--status"], { encoding: "utf8", env: { HOME: t.home, PIX_HOME: t.home, PATH: "/nowhere" } });
	assert.match(r.stdout, /live: none/);
});

test("phi's hub is renewed only when Pi's settings use this link; its failure is told, never thrown", () => {
	const t = setup(), agent = join(t.base, "agent"), phi = join(t.base, "phi.mjs"), calls = []; mkdirSync(agent); mkdirSync(t.home); writeFileSync(phi, "");
	const run = (packages, r = { status: 0 }, o = {}) => { writeFileSync(join(agent, "settings.json"), JSON.stringify({ packages })); return renewHub(t.home, { agent, phi, spawn: (...a) => { calls.push(a[1]); return r; }, ...o }); };
	for (const packages of [[], ["../other/live"], [join(t.home, "releases/abc")], ["npm:x"]]) assert.equal(run(packages), undefined);
	assert.equal(run(["../pix/live"], { status: 0 }, { phi: join(t.base, "none") }), undefined); assert.equal(calls.length, 0);
	assert.match(run([{ source: "../pix/live", extensions: ["-x"] }]), /serves this version/); assert.deepEqual(calls[0].slice(1), ["hub", "renew"]);
	assert.match(run(["../pix/live"], { status: 1, stderr: "hub did not answer\nmore" }), /NOT renewed: hub did not answer$/);
	assert.match(run(["../pix/live"], { status: 2 }), /does not know/); assert.match(run(["../pix/live"], { status: null, error: new Error("ETIMEDOUT") }), /ETIMEDOUT/);
	assert.equal(renewHub(t.home, { agent: join(t.base, "no-agent"), phi }), undefined);
});

// tools 2026-12-25: pi-x shows its own "merge to every session" median, red over 3 min; the last session to arrive writes the row.
test("merge to sessions: the last session to load writes one row; a version left early counts as never; the median turns red over 3 min", async () => {
	const { noteAllOn } = await import("../../plugins/update/times.ts"), { mergeToSessions } = await import("../../scripts/update.mjs");
	const t = setup(); t.commit(1); await update(t.home, undefined, t.o);
	const dir = join(t.home, "releases", t.live()), run = join(t.home, "run"), merged = Number(readFileSync(join(dir, ".merged"), "utf8")), at = Number(readFileSync(join(dir, ".live-at"), "utf8"));
	assert.ok(merged > 0 && at >= merged - 1000);
	mkdirSync(run); const session = (pid, root, loadedAt) => writeFileSync(join(run, `${pid}.json`), JSON.stringify({ pid, root, name: "s", loadedAt }));
	session(process.pid, join(t.home, "releases/old"), merged + 1000); assert.equal(noteAllOn(t.home), false, "one session still on the old version");
	session(process.pid, dir, merged + 90_000); session(2 ** 30, join(t.home, "releases/old"), 1); // a dead pid does not count
	// 2026-12-26: a subagent cannot reload; one still working on the old version made a 62 s move count as 497 s.
	writeFileSync(join(run, `${process.ppid}.json`), JSON.stringify({ pid: process.ppid, root: join(t.home, "releases/old"), name: "s/worker", loadedAt: 1, child: true }));
	assert.equal(noteAllOn(t.home), true); assert.equal(noteAllOn(t.home), false, "one row per version");
	assert.deepEqual(mergeToSessions(t.home), { n: 1, median: 90_000, red: false, replaced: 0 });
	t.commit(2); await update(t.home, undefined, t.o); t.commit(3); await update(t.home, undefined, t.o); // 2 replaced before anyone ran it
	const rows = readFileSync(join(t.home, "logs/merge-to-sessions.jsonl"), "utf8").trim().split("\n").map(l => JSON.parse(l));
	assert.deepEqual(rows.map(r => [r.sha, r.allOn === null]), [[basename(dir), false], [rows[1].sha, true]]);
	// tools 2026-12-26: a replaced version says so, and is not dropped silently.
	assert.ok(rows[1].replaced >= rows[1].live); const log = rs => writeFileSync(join(t.home, "logs/merge-to-sessions.jsonl"), rs.map(r => JSON.stringify(r)).join("\n") + "\n");
	log([rows[0], { ...rows[1], replaced: rows[1].merged + 60_000 }]); assert.deepEqual(mergeToSessions(t.home), { n: 1, median: 90_000, red: false, replaced: 1 });
	log([{ ...rows[1], replaced: rows[1].merged + 200_000 }]); assert.deepEqual(mergeToSessions(t.home), { n: 1, median: null, red: true, replaced: 0 });
	log([rows[0], { ...rows[0], allOn: rows[0].merged + 900_000, hand: true }]); assert.equal(mergeToSessions(t.home).n, 1, "an update by hand is left out");
	t.commit(4); await update(t.home, undefined, { ...t.o, hand: true }); t.commit(5); await update(t.home, undefined, t.o);
	assert.equal(JSON.parse(readFileSync(join(t.home, "logs/merge-to-sessions.jsonl"), "utf8").trim().split("\n").at(-1)).hand, true);
	writeFileSync(join(t.home, "logs/merge-to-sessions.jsonl"), rows.map(r => JSON.stringify({ ...r, allOn: r.merged + 200_000 })).join("\n") + "\n");
	assert.equal(mergeToSessions(t.home).red, true);
});

test("going back still needs only Node: update.mjs loads with no npm package at hand", () => {
	const r = spawnSync(process.execPath, [script, "--status"], { encoding: "utf8", cwd: tmpdir(), env: { HOME: tmpdir(), PIX_HOME: join(tmpdir(), "nope-pix"), PATH: "/nowhere", NODE_PATH: "" } });
	assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, /live: none/);
});

// tools 2026-12-26: jobs of a newer version run from ~/.pix/jobs. A version that does not know that folder leaves them without limits, untold.
test("--back names a running job that the older version cannot follow, and stops; ended jobs, and a version that knows them, do not hold it", async t => {
	const x = setup(), v1 = x.commit(1); await update(x.home, undefined, x.o); const v2 = x.commit(2); await update(x.home, undefined, x.o);
	const p = spawn("sleep", ["60"], { stdio: "ignore" }); t.after(() => p.kill("SIGKILL")); await new Promise(r => p.once("spawn", r));
	const born = execFileSync("ps", ["-o", "lstart=", "-p", String(p.pid)], { encoding: "utf8", env: { ...process.env, LC_ALL: "C", TZ: "UTC" } }).trim();
	const job = (name, pid, more = {}) => { const d = join(x.home, "jobs/s1", name); mkdirSync(d, { recursive: true }); writeFileSync(join(d, "job.json"), JSON.stringify({ id: name[0], command: "make all\nmore", session: "ml" })); writeFileSync(join(d, "pid"), pid); for (const [f, v] of Object.entries(more)) writeFileSync(join(d, f), v); };
	job("2-ended", `${p.pid} ${born}\n`, { exit: "0\n" }); job("3-reused", `${p.pid} Thu Jan  1 00:00:00 2026\n`); job("4-gone", "999999 \n"); mkdirSync(join(x.home, "jobs/s1/5-empty"));
	assert.equal(back(x.home).status, 0, "none of these runs"); assert.equal(x.live(), v1); assert.equal(back(x.home, v2).status, 0);
	job("1-runs", `${p.pid} ${born}\n`);
	const r = back(x.home, v1); assert.equal(r.status, 1); assert.equal(x.live(), v2, "nothing was switched");
	assert.match(r.stderr, new RegExp(`job 1 of ml \\(pid ${p.pid}\\): make all\n`)); assert.doesNotMatch(r.stderr, /job [2345] /);
	assert.equal(back(x.home, v1, "--force").status, 0); assert.equal(x.live(), v1); assert.equal(back(x.home, v2).status, 1, "v2 does not know them either");
	mkdirSync(join(x.home, "releases", v2, "plugins/job"), { recursive: true }); writeFileSync(join(x.home, "releases", v2, "plugins/job/disk.ts"), "");
	assert.equal(back(x.home, v2).status, 0); assert.equal(x.live(), v2);
});
