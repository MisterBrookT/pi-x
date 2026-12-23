// @area health @speed commit
// Issue #195, brook 12-21 (plan step 4, via desk): "the two repos should be in the newest version, instead of disagreeing
// with each other all the time. Every merge to phi main opens a pin-bump pull request here, auto-merged when green. The
// bump writes the full 40-character sha and the lockfile. Nothing private in public phi."
// Desk 2026-12-21: autoMergePr called exactly once across repeated ticks, no PR when the pin equals phi main, the full
// 40-char sha in package.json and package-lock.json.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { pinBumpTick, bumpIn, finishBump, phiDep, BUMP_BRANCH } = await import("../../plugins/health/pin-bump.ts");
const nightly = await import("../../scripts/nightly.mjs");

const OLD = "a".repeat(40), MAIN = "b0c1d2e3f4a5968778695a4b3c2d1e0f12345678", NEXT = "c".repeat(40);
const PIN_HEAD = "d".repeat(40); // The package commit is distinct from the base it pins.
const GH_USER = "1234567+octo-test", NOREPLY = `${GH_USER}@users.noreply.github.com`; // made up
const PHI = "git+https://github.com/MisterBrookT/phi.git";
const pkgJson = sha => JSON.stringify({ name: "@brooktang/pi-extensions", dependencies: { "@brooktang/pi-x": `${PHI}#${sha}`, yaml: "2.8.3" } }, null, 2) + "\n";
const lockJson = sha => JSON.stringify({ packages: { "": { dependencies: { "@brooktang/pi-x": `${PHI}#${sha}` } }, "node_modules/@brooktang/pi-x": { resolved: `${PHI}#${sha}` } } }, null, 2) + "\n";
const PKG = { name: "personal", repo: "https://github.com/MisterBrookT/pi-x.git" };

/** The package's repo in a temp dir, phi main and the open PRs in memory; the real autoMergePr runs on a recorded shell. */
function world({ pin = OLD, main = MAIN, packages = [PKG] } = {}) {
	const w = { pin, main, open: [], kv: {}, logs: [], shell: [], finished: [], autoMerge: 0, installs: 0, failBump: undefined };
	const pd = mkdtempSync(join(tmpdir(), "pin-bump-"));
	writeFileSync(join(pd, "package.json"), pkgJson(pin)); writeFileSync(join(pd, "package-lock.json"), lockJson(pin));
	w.pd = pd;
	w.io = {
		packages: () => packages, manifest: async () => pkgJson(w.pin), phiMain: async () => w.main, openBumps: async () => w.open,
		bump: async (p, sha) => {
			if (w.failBump) throw new Error(w.failBump);
			writeFileSync(join(pd, "package.json"), pkgJson(w.pin)); writeFileSync(join(pd, "package-lock.json"), lockJson(w.pin));
			return bumpIn(pd, p.name, sha, {
				to: (text, s) => nightly.pinned(text).to(s),
				install: d => { w.installs++; writeFileSync(join(d, "package-lock.json"), lockJson(sha)); }, // what `npm install --package-lock-only` writes
				autoMerge: o => {
					w.autoMerge++;
					const run = (cmd, a) => {
						w.shell.push([cmd, ...a].join(" "));
						if (cmd === "git" && a.join(" ") === "show HEAD:package.json") return pkgJson(w.pin);
						if (cmd === "gh" && a[0] === "api" && a[1] === "user") return GH_USER;
						if (cmd === "gh" && a[1] === "list") return "[]";
						if (cmd === "git" && a.join(" ") === "rev-parse origin/main") return PIN_HEAD;
						if (cmd === "git" && a.slice(-2).join(" ") === "rev-parse HEAD") return PIN_HEAD;
						if (cmd === "gh" && a[1] === "create") return `https://github.com/MisterBrookT/pi-x/pull/${100 + w.autoMerge}`;
						if (cmd === "gh" && a[1] === "view") return JSON.stringify({
							state: "OPEN", isDraft: false, baseRefName: "main", headRefOid: PIN_HEAD,
							mergeStateStatus: "BLOCKED", statusCheckRollup: [{ status: "IN_PROGRESS" }],
						});
						return "";
					};
					return nightly.autoMergePr({ ...o, run, copy: () => {}, tmp: () => "/tmp/wt" });
				},
			});
		},
		finish: async (_p, url) => { w.finished.push(url); },
		opened: () => structuredClone(w.kv), save: s => { w.kv = structuredClone(s); }, log: m => w.logs.push(m),
	};
	return w;
}

test("the Phi integration pin moves without installing or locking the app", () => {
	const w = world(), file = join(w.pd, "package.json");
	const text = JSON.stringify({ phi: { base: `${PHI}#${OLD}` }, dependencies: { yaml: "2.8.3" } });
	writeFileSync(file, text);
	assert.deepEqual(phiDep(text), { url: PHI.slice("git+".length), sha: OLD });
	const before = readFileSync(join(w.pd, "package-lock.json"), "utf8");
	const result = bumpIn(w.pd, "personal", MAIN, {
		to: (s, sha) => s.replace(OLD, sha), install: () => assert.fail("metadata is not a dependency"),
		autoMerge: ({ files }) => { assert.deepEqual(files, ["package.json"]); return "ok"; },
	});
	assert.equal(result, "ok");
	assert.equal(phiDep(readFileSync(file, "utf8")).sha, MAIN);
	assert.equal(readFileSync(join(w.pd, "package-lock.json"), "utf8"), before);
});

test("#195: phi main moved: one bump PR through autoMergePr, full 40-char sha in package.json and package-lock.json", async () => {
	const w = world();
	const [r] = await pinBumpTick(w.io);
	assert.equal(r.did, "bumped"); assert.match(r.url, /\/pull\/101$/);
	assert.equal(w.autoMerge, 1);
	assert.equal(MAIN.length, 40);
	assert.equal(nightly.pinned(readFileSync(join(w.pd, "package.json"), "utf8")).sha, MAIN, "package.json carries the full sha");
	assert.ok(readFileSync(join(w.pd, "package.json"), "utf8").includes(`${PHI}#${MAIN}"`));
	assert.ok(readFileSync(join(w.pd, "package-lock.json"), "utf8").includes(`${PHI}#${MAIN}`), "package-lock.json carries the full sha");
	assert.ok(!readFileSync(join(w.pd, "package-lock.json"), "utf8").includes(OLD), "no trace of the old pin in the lockfile");
	assert.deepEqual(w.shell.filter(c => /^gh pr merge/.test(c)), [`gh pr merge ${r.url} --squash --match-head-commit ${PIN_HEAD} --auto`]);
	assert.ok(w.shell.some(c => c.includes(`push -q --no-verify origin ${PIN_HEAD}:refs/heads/${BUMP_BRANCH}from-${OLD.slice(0, 12)}`)));
	assert.ok(w.shell.some(c => /add -- package\.json package-lock\.json$/.test(c)), "both files are in the commit");
	const commits = w.shell.filter(c => / commit -q -m /.test(c));
	assert.equal(commits.length, 1);
	// phi #235 (base b65e5d6a on) asks gh for the noreply address; the older base never asks and commits with git's own.
	if (w.shell.some(c => c.startsWith("gh api user"))) for (const who of ["AUTHOR", "COMMITTER"])
		assert.ok(commits[0].includes(`GIT_${who}_EMAIL=${NOREPLY} `), `${who.toLowerCase()} is the noreply address`);
	assert.deepEqual(w.kv, { personal: { from: OLD, sha: MAIN, url: r.url } });
	assert.match(w.logs[0], /package personal: pin aaaaaaa toward b0c1d2e/);
});

test("newer base commits coalesce until the tested update merges, then one tick takes the latest", async () => {
	const w = world();
	const [{ url }] = await pinBumpTick(w.io);
	w.open = [url];
	for (const sha of [NEXT, "f".repeat(40)]) {
		w.main = sha;
		assert.equal((await pinBumpTick(w.io))[0].did, "open");
	}
	assert.equal(w.autoMerge, 1);
	w.pin = MAIN; w.open = [];
	assert.equal((await pinBumpTick(w.io))[0].did, "bumped");
	assert.equal(w.kv.personal.sha, w.main);
	assert.equal(w.autoMerge, 2);
});

test("an interrupted older push recovered while main moved does not mark the newer update tried", async () => {
	const w = world({ main: NEXT });
	await pinBumpTick(w.io);
	w.pin = MAIN;
	assert.equal((await pinBumpTick(w.io))[0].did, "bumped");
	assert.equal(w.autoMerge, 2);
});

test("#195: repeated ticks are idempotent: autoMergePr stays at exactly 1 call, with or without the PR showing as open", async () => {
	const w = world();
	await pinBumpTick(w.io);
	for (let i = 0; i < 5; i++) assert.equal((await pinBumpTick(w.io))[0].did, "tried", "the sha was opened once: the closed-unmerged PR stays closed");
	assert.equal(w.autoMerge, 1);
	w.open = ["https://github.com/MisterBrookT/pi-x/pull/101"];
	assert.equal((await pinBumpTick(w.io))[0].did, "open");
	w.kv = {}; // even the state lost: the open PR alone holds the line
	for (let i = 0; i < 3; i++) assert.equal((await pinBumpTick(w.io))[0].did, "open");
	assert.equal(w.autoMerge, 1, "autoMergePr called exactly once across every tick");
	assert.equal(w.installs, 1);
});

// tools 12-24: "make sure a session reload or exit can't leave a half-done bump that blocks the next tick."
test("a bump PR whose process died before auto-merge is finished once; one on record is left alone", async () => {
	const w = world(), url = "https://github.com/MisterBrookT/pi-x/pull/101";
	w.open = [url];
	for (let i = 0; i < 3; i++) assert.equal((await pinBumpTick(w.io))[0].did, "open");
	assert.deepEqual(w.finished, [url]);
	w.open = []; // it was closed or merged: the next tick is free to bump
	assert.equal((await pinBumpTick(w.io))[0].did, "bumped");
	w.open = [w.kv.personal.url];
	await pinBumpTick(w.io);
	assert.deepEqual(w.finished, [url], "auto-merge someone turned off on a finished bump stays off");
});

test("finishing a bump: only this repo's own pin change gets auto-merge", () => {
	const pr = { isCrossRepository: false, isDraft: false, baseRefName: "main", headRefOid: PIN_HEAD, autoMergeRequest: null, files: [{ path: "package.json" }] };
	const merges = over => { const calls = []; finishBump("U", (_c, a) => { calls.push(a.join(" ")); return JSON.stringify({ ...pr, ...over }); }); return calls.slice(1); };
	assert.deepEqual(merges({}), [`pr merge U --squash --auto --match-head-commit ${PIN_HEAD}`]);
	assert.deepEqual(merges({ autoMergeRequest: {} }), []);
	for (const over of [{ isCrossRepository: true }, { isDraft: true }, { files: [{ path: "package.json" }, { path: "plugins/x.ts" }] }, { files: [] }])
		assert.throws(() => merges(over), /auto-merge left off/);
});

test("#195: one open bump per package: an open bump for an older phi sha blocks a newer one; another package is independent", async () => {
	const w = world({ packages: [PKG, { name: "other", repo: "https://github.com/MisterBrookT/other.git" }] });
	w.open = ["https://github.com/x/y/pull/7"];
	const first = await pinBumpTick({ ...w.io, openBumps: async p => p.name === "personal" ? w.open : [] });
	assert.deepEqual(first.map(r => [r.name, r.did]), [["personal", "open"], ["other", "bumped"]]);
	assert.equal(w.autoMerge, 1, "only the package with no open bump got one");
	w.main = NEXT; // phi merges again while the first PR is still open
	const second = await pinBumpTick({ ...w.io, openBumps: async p => p.name === "personal" ? w.open : [{ x: 1 }].map(() => "https://x/pull/9") });
	assert.deepEqual(second.map(r => r.did), ["open", "open"]);
	assert.equal(w.autoMerge, 1, "never a second open bump for a package");
});

test("#195: current pin equals phi main: no PR, no clone, no kv write", async () => {
	const w = world({ pin: MAIN });
	let touched = 0;
	for (let i = 0; i < 3; i++) assert.deepEqual(await pinBumpTick({ ...w.io, openBumps: async () => { touched++; return []; }, bump: async () => { touched++; return ""; } }), [{ name: "personal", did: "same" }]);
	assert.equal(touched, 0); assert.equal(w.autoMerge, 0); assert.deepEqual(w.kv, {}); assert.deepEqual(w.shell, []);
});

test("#195: a failure opens nothing, is logged, and the next tick tries again; one package failing does not stop the next", async () => {
	const w = world({ packages: [PKG, { name: "other", repo: "https://github.com/MisterBrookT/other.git" }] });
	w.failBump = "gh: HTTP 502\nmore";
	const bad = await pinBumpTick({ ...w.io, bump: async p => { if (p.name === "personal") throw new Error("gh: HTTP 502\nmore"); return "https://x/pull/5"; } });
	assert.deepEqual(bad.map(r => r.did), ["failed", "bumped"]);
	assert.deepEqual(w.kv, { other: { from: OLD, sha: MAIN, url: "https://x/pull/5" } }, "a failed package leaves no record");
	assert.match(w.logs[0], /package personal: pin bump failed: gh: HTTP 502$/);
	w.failBump = undefined;
	assert.equal((await pinBumpTick(w.io))[0].did, "bumped");
	assert.equal(w.autoMerge, 1);
});

test("#195: no bump with a short sha or a lockfile that did not take the sha; a package without a phi pin is left alone", async () => {
	const w = world();
	assert.throws(() => bumpIn(w.pd, "personal", MAIN.slice(0, 12), { to: () => "", install: () => {}, autoMerge: () => { throw new Error("no"); } }), /40-character/);
	assert.throws(() => bumpIn(w.pd, "personal", MAIN, { to: (t, s) => nightly.pinned(t).to(s), install: () => {}, autoMerge: () => { throw new Error("PR opened"); } }), /package-lock\.json does not carry/);
	assert.deepEqual(await pinBumpTick({ ...w.io, phiMain: async () => MAIN.slice(0, 12) }), [{ name: "personal", did: "none" }], "an abbreviated phi main is never written");
	assert.equal(phiDep(JSON.stringify({ dependencies: { yaml: "1" } })), undefined);
	assert.deepEqual(phiDep(pkgJson(OLD)), { url: "https://github.com/MisterBrookT/phi.git", sha: OLD });
	assert.deepEqual(await pinBumpTick({ ...w.io, manifest: async () => JSON.stringify({ dependencies: {} }) }), [{ name: "personal", did: "none" }]);
});

test("#195: the health runner calls the tick once per run, after the nightly tracking", () => {
	const src = readFileSync(new URL("../../plugins/health/runner.ts", import.meta.url), "utf8");
	assert.ok(src.indexOf("await trackNightly()") < src.indexOf('import("./pin-bump.ts")'));
	assert.equal(src.match(/import\("\.\/pin-bump\.ts"\)/g).length, 1);
});
