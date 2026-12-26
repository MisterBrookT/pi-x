// @area tools @speed commit
// tools 2026-12-26: pi-x's PR check never had the step "a new or changed test must fail on the base code". These cases run it on a
// small repo of their own.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { passOnBase, testsToCheck } from "../../scripts/base-check.mjs";

const T = 'import test from "node:test"; import assert from "node:assert/strict"; import { n } from "../src.mjs";\n';
const is = v => `${T}test("n", () => assert.equal(n, ${v}));\n`, old = "// @passes-on-base an older change\n";
/** A repo whose base has src.mjs n = 1; `files` are written on top, not committed. */
function repo(files, before = {}) {
	const dir = realpathSync(mkdtempSync(join(tmpdir(), "bc-"))), git = (...a) => execFileSync("git", a, { cwd: dir, encoding: "utf8" });
	const put = o => { for (const [f, s] of Object.entries(o)) { mkdirSync(dirname(join(dir, f)), { recursive: true }); writeFileSync(join(dir, f), s); } };
	git("init", "-q", "-b", "main"); put({ "src.mjs": "export const n = 1;\n", ...before }); git("add", "."); git("commit", "-qm", "base"); put(files);
	return { dir, git, base: git("rev-parse", "HEAD").trim() };
}

test("a test that passes without the change is named; one that needs the change is not", async () => {
	const files = ["tests/good.test.mjs", "tests/weak.test.mjs"], r = repo({ "src.mjs": "export const n = 2;\n", [files[0]]: is(2), [files[1]]: is("n") });
	assert.deepEqual(testsToCheck(files, r.base, r.dir).check, files);
	assert.deepEqual(await passOnBase(files, r.base, r.dir), ["tests/weak.test.mjs"]);
	assert.equal(r.git("worktree", "list").trim().split("\n").length, 1, "the base's worktree is gone");
});

test("the opt-out line counts only in the change that adds it; a new comment is no new test", () => {
	const f = n => `tests/${n}.test.mjs`, before = { [f("old")]: old + is(1), [f("dropped")]: old + is(1), [f("comment")]: is(1), [f("same")]: is(1) };
	const r = repo({ [f("old")]: old + is(2), [f("dropped")]: is(1), [f("comment")]: `// why\n${is(1)}`, [f("tagged")]: `// @passes-on-base only a guard\n${is(1)}`, [f("bare")]: `// @passes-on-base\n${is(1)}` }, before);
	const { check, skip } = testsToCheck(["old", "dropped", "comment", "same", "tagged", "bare"].map(f), r.base, r.dir);
	assert.deepEqual(check, [f("old"), f("bare")], "an old line exempts nothing, and a line without a reason neither");
	assert.deepEqual(skip, [f("tagged")]);
});

test("a new helper goes to the base with its test, so the test is not red only for the lack of it", async () => {
	const files = ["tests/a.test.mjs"], r = repo({ "tests/helpers/h.mjs": "export const one = 1;\n", [files[0]]: `import { one } from "./helpers/h.mjs";\n${is("one")}` });
	const { support } = testsToCheck(files, r.base, r.dir);
	assert.deepEqual(support, ["tests/helpers/h.mjs"]);
	assert.deepEqual(await passOnBase(files, r.base, r.dir, { support }), files);
});

test("a test that hangs on the base is killed and counts as failing there", async () => {
	const files = ["tests/hang.test.mjs"], r = repo({ [files[0]]: 'import test from "node:test"; test("h", () => new Promise(() => setInterval(() => {}, 1000)));\n' });
	assert.deepEqual(await passOnBase(files, r.base, r.dir, { fileMs: 1500 }), []);
	assert.equal(r.git("worktree", "list").trim().split("\n").length, 1, "the base's worktree is gone");
});
