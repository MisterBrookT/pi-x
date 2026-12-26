// @area health @speed commit
// tools 2026-12-26: "make it impossible to miss next time": VS Code ran its own Pi 1.10.0 and had no Opus 5.6, and one session stayed
// on an old release for days. A session older than the installed Pi, pi-x or phi is named once: which, what, where it was started.
import "../account/phi-host.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { lutimesSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const { checkOldVersions } = await import("../../plugins/health/old-versions.ts");
const { kvSet } = await import("../../plugins/shared/phidb.ts");
const HOUR = 3_600_000;

function world(t) {
	kvSet("health-old-versions", null); kvSet("health-behind-since", null);
	const base = mkdtempSync(join(tmpdir(), "old-versions-")), now = Date.now(), pix = join(base, "pix"), phi = join(base, "phi"), pkg = join(base, "pi/package.json");
	for (const d of [pix, phi]) for (const v of ["r1", "r2", "r3"]) mkdirSync(join(d, "releases", v), { recursive: true });
	for (const d of [pix, phi]) mkdirSync(join(d, "run"));
	mkdirSync(join(base, "pi"));
	const since = (path, hours) => utimesSync(path, new Date(now - hours * HOUR), new Date(now - hours * HOUR));
	const install = (version, hours = 5) => { writeFileSync(pkg, JSON.stringify({ version })); since(pkg, hours); };
	const link = (d, v, hours = 5) => { rmSync(join(d, "live"), { force: true }); symlinkSync(join(d, "releases", v), join(d, "live")); const at = new Date(now - hours * HOUR); lutimesSync(join(d, "live"), at, at); };
	const session = (pid, name, { pi, x = "r2", p = "r2", child, held, at = pid } = {}) => {
		writeFileSync(join(pix, "run", `${pid}.json`), JSON.stringify({ pid, name, root: join(pix, "releases", x), loadedAt: at, held, ...(pi ? { pi } : {}), ...(child ? { child } : {}) }));
		writeFileSync(join(phi, "run", `${pid}.json`), JSON.stringify({ pid, root: join(phi, "releases", p), loadedAt: pid }));
	};
	const gone = new Set(), end = pid => gone.add(pid);
	install("1.12.0"); link(pix, "r2"); link(phi, "r2");
	const check = (at = now) => checkOldVersions({ now: at, pix, phi, piPackage: pkg, alive: pid => !gone.has(pid), startedBy: pid => pid === 11 ? "VS Code" : "tmux phi-hub" });
	t.after(() => rmSync(base, { recursive: true, force: true }));
	return { check, install, link, session, end, pix, phi, now };
}

test("two Pi versions side by side: only the older one is named, with its version and where it was started", async t => {
	const w = world(t); w.session(11, "finbench-3", { pi: "1.10.0" }); w.session(12, "blog", { pi: "1.12.0" });
	const r = await w.check();
	assert.match(r.fail, /finbench-3 \(VS Code, pid 11\): Pi 1\.10\.0, installed 1\.12\.0/); assert.doesNotMatch(r.fail, /blog/);
});

test("versions compare as numbers, and a newer Pi than the installed one is not old", async t => {
	const w = world(t); w.session(11, "a", { pi: "1.9.3" }); w.session(12, "b", { pi: "1.13.0" });
	const r = await w.check(); assert.match(r.fail, /^1 session/); assert.match(r.fail, /a \(VS Code/);
});

test("a session on an old pix or phi release is named, once: the next release says nothing new about it", async t => {
	const w = world(t); w.session(11, "finbench-3", { pi: "1.12.0", x: "r1", p: "r1" });
	const r = await w.check(); assert.match(r.fail, /finbench-3 .*: pix r1, live r2; phi r1, live r2/);
	w.link(w.pix, "r3"); assert.deepEqual(await w.check(w.now + HOUR), r, "same text and same run, so the alert is not sent again");
	w.session(12, "blog", { pi: "1.10.0", x: "r3" }); const next = await w.check(w.now + 2 * HOUR);
	assert.notEqual(next.run, r.run); assert.match(next.fail, /blog/);
	w.end(12); assert.equal((await w.check(w.now + 3 * HOUR)).run, next.run, "one that ends is no news");
	w.end(11); assert.deepEqual(await w.check(w.now + 4 * HOUR), {});
});

test("nothing in the first hour after an update, and nothing about helpers or ended sessions", async t => {
	const w = world(t); w.link(w.pix, "r3", 0.5); w.install("1.12.0", 0.5);
	w.session(11, "a", { pi: "1.10.0", x: "r2" }); w.session(12, "helper", { pi: "1.12.0", p: "r1", child: true });
	assert.deepEqual(await w.check(), {});
	assert.match((await w.check(w.now + HOUR)).fail, /a \(VS Code/);
	w.end(11); assert.deepEqual(await w.check(w.now + HOUR), {});
});

test("once per session and version: a restart on the same old Pi is no news, a second old version is", async t => {
	const w = world(t); w.session(11, "finbench-3", { pi: "1.10.0" }); const r = await w.check(); assert.match(r.fail, /Pi 1\.10\.0/);
	w.end(11); w.session(21, "finbench-3", { pi: "1.10.0", at: 99 }); assert.equal((await w.check(w.now + HOUR)).run, r.run);
	w.session(21, "finbench-3", { pi: "1.9.0", at: 99 }); assert.notEqual((await w.check(w.now + 2 * HOUR)).run, r.run);
});

test("a session whose reload is only held is not named; it is once nothing holds it and it still stays", async t => {
	const w = world(t); w.session(11, "a", { pi: "1.12.0", x: "r1", held: true }); w.session(12, "b", { pi: "1.12.0", p: "r1", held: true });
	assert.deepEqual(await w.check(), {});
	w.session(11, "a", { pi: "1.12.0", x: "r1", held: false }); assert.match((await w.check()).fail, /^1 session .*a \(VS Code/);
	w.end(11); w.end(12); w.session(13, "busy", { pi: "1.10.0", held: true }); assert.match((await w.check()).fail, /busy .*Pi 1\.10\.0/, "no reload is due, so nothing will move it");
});

test("a named session that is held for a while is not named again, and an alert names only what is new", async t => {
	const w = world(t); w.session(11, "a", { pi: "1.12.0", x: "r1" }); const first = await w.check(); assert.match(first.fail, /a \(VS Code/);
	w.session(11, "a", { pi: "1.12.0", x: "r1", held: true }); assert.deepEqual(await w.check(), first, "still old: same text and run, so nothing is sent");
	w.session(11, "a", { pi: "1.12.0", x: "r1" }); assert.deepEqual(await w.check(), first, "told before");
	w.session(12, "b", { pi: "1.10.0" }); const r = await w.check(); assert.match(r.fail, /^1 session .*b \(tmux/);
});

test("releases 25 minutes apart do not restart the hour: a session left behind is named once, after 60 minutes", async t => {
	const w = world(t), MIN = 60_000, named = []; w.session(11, "finbench-3", { pi: "1.12.0", x: "r1" });
	mkdirSync(join(w.pix, "releases/r4"));
	for (let m = 0; m <= 180; m += 5) {
		if (m === 0 || m === 25 || m === 50) w.link(w.pix, `r${2 + m / 25}`, -m / 60);
		const r = await w.check(w.now + m * MIN); if (r.fail && r.run !== named.at(-1)?.run) named.push({ m, ...r });
	}
	assert.deepEqual(named.map(n => n.m), [60]); assert.match(named[0].fail, /finbench-3 .*: pix r1, live r4/);
});

test("a session that follows each release starts its hour again each time, also when no check saw it up to date", async t => {
	const w = world(t), MIN = 60_000; mkdirSync(join(w.pix, "releases/r4"));
	w.session(11, "a", { pi: "1.12.0", x: "r1" }); w.link(w.pix, "r2", 0); assert.deepEqual(await w.check(), {});
	w.session(11, "a", { pi: "1.12.0", x: "r2", at: w.now + 40 * MIN }); w.link(w.pix, "r3", -50 / 60);
	assert.deepEqual(await w.check(w.now + 70 * MIN), {}); assert.match((await w.check(w.now + 110 * MIN)).fail, /pix r2, live r3/);
});

test("the hour goes on while a reload is held and when the session starts again on the same old version", async t => {
	const w = world(t), MIN = 60_000; w.link(w.pix, "r3", 0); w.session(11, "a", { pi: "1.12.0", x: "r2", held: true });
	assert.deepEqual(await w.check(), {}); w.end(11); assert.deepEqual(await w.check(w.now + 10 * MIN), {});
	w.session(21, "a", { pi: "1.12.0", x: "r2", at: w.now + 20 * MIN }); assert.match((await w.check(w.now + 60 * MIN)).fail, /a \(tmux/);
});

// tools 2026-12-26: finbench-3 was named for its pi-x while its phi was only minutes behind; an hour later phi would have named it again.
test("a named session is not named again when another part of it falls behind, also from a record that holds one part only", async t => {
	const w = world(t), MIN = 60_000; w.link(w.phi, "r3", 0.2); w.session(11, "finbench-3", { pi: "1.12.0", x: "r1", p: "r2" });
	const r = await w.check(); assert.match(r.fail, /finbench-3 .*: pix r1, live r2; phi r2, live r3/, "all its old parts in the one message");
	for (const m of [50, 120]) assert.deepEqual(await w.check(w.now + m * MIN), r);
	w.link(w.pix, "r3", -3); w.install("1.13.0", -3); assert.deepEqual(await w.check(w.now + 300 * MIN), r, "nor by a later release or Pi");
	kvSet("health-old-versions", { ids: ["finbench-3 pi-x r1"], text: "told", run: "1" }); // saved under the old name
	assert.deepEqual(await w.check(w.now + 310 * MIN), { fail: "told", run: "1" });
});

test("a named session that reopens on the live version and falls behind again later is named again", async t => {
	const w = world(t); w.session(11, "finbench-3", { pi: "1.12.0", x: "r1", p: "r1" }); const r = await w.check(); assert.match(r.fail, /pix r1, live r2/);
	w.end(11); w.session(21, "finbench-3", { pi: "1.12.0", at: w.now + HOUR }); assert.deepEqual(await w.check(w.now + HOUR), {});
	w.link(w.pix, "r3", -2); assert.deepEqual(await w.check(w.now + 2.5 * HOUR), {}, "its own hour first");
	const next = await w.check(w.now + 3 * HOUR); assert.notEqual(next.run, r.run); assert.match(next.fail, /finbench-3 .*: pix r2, live r3/);
});

test("two sessions behind at once are both named, in one message", async t => {
	const w = world(t); w.session(11, "a", { pi: "1.12.0", x: "r1" }); w.session(12, "b", { pi: "1.12.0", p: "r1" });
	const r = await w.check(); assert.match(r.fail, /^2 sessions/); assert.match(r.fail, /a \(VS Code, pid 11\): pix r1/); assert.match(r.fail, /b \(tmux phi-hub, pid 12\): phi r1/);
	assert.deepEqual(await w.check(w.now + 2 * HOUR), r);
});

// tools 2026-12-26: "Alert fixed: cleared" was sent while finbench-3 still ran its old release. A release had changed what the check
// saves, so its hour began again and the check found nobody behind. Cleared means: the named session is current or gone.
test("a named session stays named until it is current or gone, also when the check's saved hours are lost", async t => {
	const w = world(t); w.session(11, "finbench-3", { pi: "1.12.0", x: "r1" }); const r = await w.check(); assert.match(r.fail, /finbench-3/);
	kvSet("health-behind-since", null); w.link(w.pix, "r3", 0);
	assert.deepEqual(await w.check(w.now + 60_000), r, "its hour starts again, the alert stays");
	assert.deepEqual(await w.check(w.now + 2 * HOUR), r);
	w.session(11, "finbench-3", { pi: "1.12.0", x: "r1", held: true }); assert.deepEqual(await w.check(w.now + 2 * HOUR), r, "a held reload is not a finished one");
	w.session(11, "finbench-3", { pi: "1.12.0", x: "r3" }); assert.deepEqual(await w.check(w.now + 3 * HOUR), {}, "current: cleared");
});

test("a named session that ends clears the alert", async t => {
	const w = world(t); w.session(11, "a", { pi: "1.12.0", x: "r1" }); assert.ok((await w.check()).fail);
	kvSet("health-behind-since", null); w.end(11); assert.deepEqual(await w.check(w.now + 60_000), {});
});
