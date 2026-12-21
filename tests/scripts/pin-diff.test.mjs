// @area tools @speed commit
// brook 2026-12-16 ("a phi-personal PR that bumps its phi pin counts as a foundation change, so CI runs all 291 test
// files: PR #65 took 4.7 min, budget 3 min"): a pin-only bump selects tests by the phi files changed between the old and
// new pin, mapped through this repo's imports of the linked base; the whole tier only when that phi diff touches a
// foundation (the hermetic preload, the runner). Other package changes keep the whole tier. The npm and Playwright cache
// keys ignore the pin lines. Hermetic: a fixture repo and an injected phi diff, no network.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { execFileSync } from "node:child_process";
import { lockKey, phiChanged, pinBump, selectInput, stripPin } from "../../scripts/pin-diff.mjs";
import { affected, importers } from "../../scripts/test-select.mjs";

const URL_ = "https://github.com/MisterBrookT/phi.git", A = "a".repeat(40), B = "b".repeat(40);
const pkg = (sha, extra = {}) => JSON.stringify({ dependencies: { "@brooktang/pi-x": `git+${URL_}#${sha}`, ...extra } }, null, 2);
const lock = (sha, extra = {}) => JSON.stringify({ packages: { "": { dependencies: { "@brooktang/pi-x": `git+${URL_}#${sha}`, ...extra } }, "node_modules/@brooktang/pi-x": { version: "0.7.2", resolved: `git+ssh://git@github.com/MisterBrookT/phi.git#${sha}`, integrity: `sha512-${sha}` } } }, null, 2);
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")));
const git = (cwd, ...a) => execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...a], { cwd, env, encoding: "utf8" });
const write = (root, files) => { for (const [f, s] of Object.entries(files)) { mkdirSync(join(root, dirname(f)), { recursive: true }); writeFileSync(join(root, f), s); } };

/** A repo on pin A with a linked base (plugins/core -> base), then the working tree moved to `next`. */
function fixture(next) {
	const root = mkdtempSync(join(tmpdir(), "pin-")), base = join(root, ".base");
	write(base, { "plugins/core/config.ts": "export const c = 1;", "plugins/core/db.ts": "import './config.ts';", "plugins/core/other.ts": "", "tests/helpers/hermetic.mjs": "" });
	write(root, {
		"package.json": pkg(A), "package-lock.json": lock(A), ".gitignore": ".base/\n",
		"plugins/acc/a.ts": "import '../core/db.ts';",
		"tests/acc/a.test.mjs": "import '../../plugins/acc/a.ts';",
		"tests/acc/b.test.mjs": "",
		"tests/flow-base-baseline.test.mjs": "readFileSync('node_modules/@brooktang/pi-x/tests/file-size-baseline.json')",
	});
	mkdirSync(join(root, "tests/helpers"), { recursive: true });
	symlinkSync(join(base, "plugins/core"), join(root, "plugins/core"));
	symlinkSync(join(base, "tests/helpers/hermetic.mjs"), join(root, "tests/helpers/hermetic.mjs"));
	git(root, "init", "-q"); git(root, "add", "-A"); git(root, "commit", "-qm", "base");
	write(root, next);
	return root;
}
const TESTS = ["tests/acc/a.test.mjs", "tests/acc/b.test.mjs", "tests/flow-base-baseline.test.mjs"];
const select = (root, phi) => {
	const changed = git(root, "diff", "--name-only", "HEAD").split("\n").filter(Boolean);
	const s = selectInput(root, "HEAD", changed, TESTS, { diff: () => phi });
	const a = affected(s.changed, TESTS, { root, smoke: [], rev: s.files && importers(root, s.files) });
	return { ...s, all: a.all, files: TESTS.filter(t => a.files.includes(t) || s.extra.includes(t)) };
};

test("a disposable pin comparison disables Git background maintenance before cleanup", () => {
	const calls = [];
	const run = args => { calls.push(args); return args[0] === "diff" ? "plugins/acc/a.ts\n" : ""; };
	assert.deepEqual(phiChanged({ url: URL_, from: A, to: B }, run), ["plugins/acc/a.ts"]);
	assert.ok(calls.find(args => args[0] === "fetch").includes("--no-auto-maintenance"));
});

test("changing only the metadata pin selects by Phi paths without touching the lock", () => {
	const root = fixture({});
	const metadata = sha => JSON.stringify({ phi: { base: `git+${URL_}#${sha}` } });
	write(root, { "package.json": metadata(A), "package-lock.json": "{}" });
	git(root, "commit", "-am", "metadata");
	write(root, { "package.json": metadata(B) });
	assert.deepEqual(select(root, ["plugins/core/config.ts"]).files, ["tests/acc/a.test.mjs"]);
	assert.deepEqual(pinBump(root, "HEAD"), { url: URL_, from: A, to: B });
});

test("a pin-only bump runs the tests that reach the moved phi files, not the whole tier", () => {
	const r = select(fixture({ "package.json": pkg(B), "package-lock.json": lock(B) }), ["plugins/core/config.ts", "docs/x.md", "tests/file-size-baseline.json"]);
	assert.deepEqual(r.bump, { url: URL_, from: A, to: B });
	assert.equal(r.all, false);
	assert.deepEqual(r.files, ["tests/acc/a.test.mjs", "tests/flow-base-baseline.test.mjs"], "a chain through the linked base, and a test reading a moved phi file through the package");
	assert.deepEqual(select(fixture({ "package.json": pkg(B), "package-lock.json": lock(B) }), ["plugins/core/other.ts"]).files, []);
});

test("a pin bump whose phi diff touches a foundation runs the whole tier", () => {
	for (const p of ["tests/helpers/hermetic.mjs", "scripts/test-run.mjs", "package-lock.json"])
		assert.equal(select(fixture({ "package.json": pkg(B), "package-lock.json": lock(B) }), [p]).all, true, p);
});

test("any other package change keeps the whole tier", () => {
	const r = select(fixture({ "package.json": pkg(B, { ws: "8.0.0" }), "package-lock.json": lock(B, { ws: "8.0.0" }) }), ["plugins/core/other.ts"]);
	assert.equal(r.bump, undefined);
	assert.equal(r.all, true);
	assert.equal(pinBump(fixture({ "package.json": pkg(A, { ws: "8.0.0" }), "package-lock.json": lock(A, { ws: "8.0.0" }) }), "HEAD"), undefined);
});

test("cache keys ignore the pin lines; the workflow keys npm and Playwright on them", () => {
	assert.equal(stripPin(lock(A)), stripPin(lock(B)));
	assert.notEqual(stripPin(lock(A)), stripPin(lock(A, { ws: "8.0.0" })));
	const r1 = fixture({}), r2 = fixture({ "package-lock.json": lock(B) });
	assert.equal(lockKey(r1), lockKey(r2));
	const y = readFileSync(new URL("../../.github/workflows/test.yml", import.meta.url), "utf8");
	assert.doesNotMatch(y, /hashFiles\('package-lock\.json'\)/);
	assert.match(y, /node scripts\/pin-diff\.mjs --lock-key/);
});
