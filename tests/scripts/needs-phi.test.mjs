// @area tools @speed commit
// Which tests run without phi (scripts/needs-phi.mjs): a test, or a helper it imports, that names a phi file this repo lacks needs phi.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { phiFilesOf, phiLinked } from "../../scripts/needs-phi.mjs";

function repo(files) {
	const root = mkdtempSync(join(tmpdir(), "needs-phi-"));
	for (const [f, text] of Object.entries(files)) { mkdirSync(dirname(join(root, f)), { recursive: true }); writeFileSync(join(root, f), text); }
	return root;
}
const files = {
	"plugins/shared/a.ts": "",
	"tests/helpers/own.mjs": "",
	"tests/helpers/hub.mjs": 'import "../../plugins/remote/hub.ts";',
	"tests/x/own.test.mjs": 'import "../../plugins/shared/a.ts"; import "../helpers/own.mjs";',
	"tests/x/direct.test.mjs": 'await import("../../plugins/core/b.ts");',
	"tests/x/helper.test.mjs": 'import "../helpers/hub.mjs";',
	"tests/x/fixtures/hub.mjs": 'import "../../../plugins/remote/hub.ts";',
	"tests/x/started.test.mjs": 'spawn(process.execPath, [join(here, "fixtures/hub.mjs")]);',
	"tests/x/named.test.mjs": 'read("apps/kaji/quota.py");',
};

test("a test needs phi through its imports, its helpers' imports, a fixture it starts, or a phi path it names", () => {
	const needs = phiFilesOf(repo(files)), of = n => [...needs(`tests/x/${n}.test.mjs`)];
	assert.deepEqual(of("own"), []);
	assert.deepEqual(of("direct"), ["plugins/core/b.ts"]);
	assert.deepEqual(of("helper"), ["plugins/remote/hub.ts"]);
	assert.deepEqual(of("started"), ["plugins/remote/hub.ts"], "a fixture it starts by path");
	assert.deepEqual(of("named"), ["apps/kaji/quota.py"]);
});

test("the answer is the same once a phi checkout is linked in", () => {
	const root = repo(files), phi = repo({ "plugins/core/b.ts": "" });
	assert.equal(phiLinked(root), false);
	symlinkSync(join(phi, "plugins/core"), join(root, "plugins/core"));
	assert.equal(phiLinked(root), true);
	assert.deepEqual([...phiFilesOf(root)("tests/x/direct.test.mjs")], ["plugins/core/b.ts"]);
});
