// @area tools @speed commit
// Rules (tools, 2026-12-25): with the setting on, a new commit of main goes live by itself; a commit is taken once, so going back
// stays back; one that fails keeps the old version, is tried twice, and its owner is told once.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { look, movedFiles, notReadLive } from "../../scripts/follow.mjs";

function world(o = {}) {
	const w = { on: true, live: "aaa", main: "aaa111", state: {}, tried: [], told: [], moved: ["plugins/a.ts"], result: { code: 0, out: "[update] live" }, ...o };
	w.look = () => look({ enabled: () => w.on, live: () => w.live, newest: () => w.main, moved: () => w.moved, load: () => w.state, save: s => { w.state = s; }, log() {}, tell: async (_s, t) => { w.told.push(t); },
		update: sha => { w.tried.push(sha); if (w.result.code === 0) w.live = sha.slice(0, 3); return w.result; } });
	return w;
}

test("off, or nothing installed: main is not even asked", async () => {
	for (const o of [{ on: false }, { live: undefined }]) { const w = world({ ...o, main: "bbb111" }); await w.look(); assert.deepEqual([w.tried, w.state], [[], {}]); }
});

test("a new commit goes live once; going back stays back until main moves again", async () => {
	const w = world(); assert.equal(await w.look(), "up to date"); w.main = "bbb111"; assert.equal(await w.look(), "updated"); assert.equal(w.live, "bbb");
	w.live = "aaa"; assert.equal(await w.look(), "dealt with"); assert.equal(w.live, "aaa");
	w.main = "ccc111"; assert.equal(await w.look(), "updated"); assert.deepEqual(w.tried, ["bbb111", "ccc111"]); assert.deepEqual(w.told, []);
});

test("a version installed by hand and taken back is not installed again", async () => {
	const w = world({ live: "bbb", main: "bbb111" }); await w.look(); w.live = "aaa"; await w.look(); assert.deepEqual(w.tried, []);
});

test("a failing commit is tried twice and told once; the next commit is tried again", async () => {
	const w = world({ main: "bbb111", result: { code: 1, out: "building\n[update] nothing was switched: no answer" } });
	for (let i = 0; i < 5; i++) await w.look();
	assert.equal(w.tried.length, 2); assert.equal(w.told.length, 1); assert.match(w.told[0], /aaa stays: .*no answer/); assert.equal(w.live, "aaa");
	w.main = "ccc111"; w.result = { code: 0, out: "" }; assert.equal(await w.look(), "updated");
});

test("an update by hand that is running is no failed try", async () => {
	const w = world({ main: "bbb111", result: { code: 1, out: "nothing was switched: another update is running (pid 5)" } });
	for (let i = 0; i < 3; i++) assert.equal(await w.look(), "busy"); assert.deepEqual(w.told, []);
});

test("live, but the hub did not follow: the owner hears it", async () => {
	const w = world({ main: "bbb111", result: { code: 0, out: "[update] live\n[update] phi's hub NOT renewed: x" } }); await w.look(); assert.match(w.told[0], /is live, but: .*NOT renewed/);
});

// tools 12-26: a merge of tests or docs only reloaded every session for files no session reads.
test("tests or docs only: nothing is installed, nobody is told; the next code commit goes live", async () => {
	const w = world({ main: "bbb111", moved: ["tests/a/b.test.mjs", "docs/a.md"] });
	assert.equal(await w.look(), "no release"); assert.equal(await w.look(), "dealt with"); assert.deepEqual([w.tried, w.told, w.live], [[], [], "aaa"]);
	w.main = "ccc111"; w.moved = ["tests/a/b.test.mjs", "plugins/a.ts"]; assert.equal(await w.look(), "updated"); assert.deepEqual(w.tried, ["ccc111"]);
});

test("git cannot tell what moved: it is installed", async () => {
	const w = world({ main: "bbb111", moved: [] }); assert.equal(await w.look(), "updated");
});

test("which files the live version does not read", () => {
	for (const f of ["tests/a.test.mjs", "tests/remote/web/a.test.mjs", "tests/account/scratch.mjs", "docs/a.md", "docs/method/a.md", "tests/quarantine.json", "tests/knip-baseline.json"]) assert.equal(notReadLive([f]), true, f);
	for (const f of ["tests/helpers/hermetic.mjs", "tests/fixtures/a.mjs", "tests/other.json", "docs/shot.png", "plugins/a/README.md", "README.md", "package.json", "scripts/test.mjs"]) {
		assert.equal(notReadLive([f]), false, f); assert.equal(notReadLive(["tests/a.test.mjs", f]), false, f);
	}
});

test("everything since the live commit counts, not only the last merge; a file moved out of plugins counts too", () => {
	const d = mkdtempSync(join(tmpdir(), "follow-")), repo = join(d, "work"), home = join(d, "home"); mkdirSync(repo); mkdirSync(home);
	const git = (...a) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
	const commit = (f, text) => { mkdirSync(dirname(join(repo, f)), { recursive: true }); writeFileSync(join(repo, f), text); git("add", "-A"); git("commit", "-qm", f); return git("rev-parse", "HEAD"); };
	git("init", "-q", "-b", "main"); const live = commit("plugins/a.mjs", "a long enough line to be seen as the same file\n").slice(0, 12);
	const tested = commit("tests/a.test.mjs", "1"); assert.deepEqual(movedFiles(home, live, tested, repo), ["tests/a.test.mjs"]);
	git("mv", "plugins/a.mjs", "tests/a.mjs"); git("commit", "-qm", "moved"); const doc = commit("docs/a.md", "a");
	assert.deepEqual(movedFiles(home, live, doc, repo), ["docs/a.md", "plugins/a.mjs", "tests/a.mjs", "tests/a.test.mjs"]);
	assert.deepEqual(movedFiles(home, "000000000000", doc, repo), []);
});

// The rule names what live code reads; this fails when a plugin or script starts to load other test code.
test("no plugin or script loads test code outside tests/helpers and tests/fixtures", () => {
	const loads = /(?:from|import\(|join\([^)]*|new URL\()\s*["'`][./]*tests\/(?!helpers\/|fixtures\/)[^"'`]+\.mjs/;
	assert.match('import x from "../tests/core/a.mjs"', loads); assert.doesNotMatch('import x from "../tests/helpers/a.mjs"', loads);
	const files = execFileSync("git", ["ls-files", "plugins", "scripts"], { encoding: "utf8" }).split("\n").filter(f => /\.(mjs|js|ts)$/.test(f) && existsSync(f));
	assert.ok(files.length > 50); assert.deepEqual(files.filter(f => loads.test(readFileSync(f, "utf8"))), []);
});
