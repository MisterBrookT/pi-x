// @area tools @speed pr
// pi-x's lint, dead code, type and file-size checks are its own (separate.md, 2026-12-25). CI runs them (test.yml); this file
// only checks that they and the own test job need no phi.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../..", import.meta.url));
const read = f => readFileSync(root + f, "utf8");

test("the checks and the own test job name no phi checkout; the phi job links its newest main", () => {
	for (const f of ["eslint.config.mjs", "eslint.typed.config.mjs", "knip.config.js", "tsconfig.json"]) assert.doesNotMatch(read(f), /["'][^"'\n]*\.base\/[^"'\n]*\.(mjs|json|js)["']/, f);
	assert.ok(read(".githooks/pre-commit").includes("node scripts/checks.mjs"));
	const ci = read(".github/workflows/test.yml"), own = ci.slice(ci.indexOf("\n  shard:"), ci.indexOf("\n  phi:")), phi = ci.slice(ci.indexOf("\n  phi:"), ci.indexOf("\n  mac:")), gate = ci.slice(ci.indexOf("\n  test:"));
	assert.doesNotMatch(own, /MisterBrookT\/phi|link-base|path: \.base/);
	for (const s of ["npm run test:standalone", "node scripts/checks.mjs\n", "node scripts/checks.mjs eslint-typed", "scripts/test.mjs --own"]) assert.ok(own.includes(s), s);
	assert.match(phi, /repository: MisterBrookT\/phi\n\s+ref: main\n/, "the pair a release would take");
	assert.ok(phi.includes("npm run link-base") && phi.includes("scripts/test.mjs --phi"));
	// mac runs only for a new Pi (deps/pi-*): skipped is fine there, red or cancelled is not.
	assert.ok(gate.includes("needs: [shard, phi, mac]"));
	for (const x of ['needs.shard.result }}" = "success"', 'needs.phi.result }}" = "success"', 'needs.mac.result }}" != "failure"', 'needs.mac.result }}" != "cancelled"']) assert.ok(gate.includes(x), x);
});

// tools 2026-12-26 (audit): 465 lines of dead code stayed because knip counts a test as a user. Rule: a file only tests use is named.
test("the dead code check names a file that only its test uses", async () => {
	const { testOnlyFiles } = await import("../../scripts/checks.mjs");
	const { mkdtempSync, mkdirSync, symlinkSync, writeFileSync, rmSync, copyFileSync } = await import("node:fs"), { tmpdir } = await import("node:os"), { join } = await import("node:path");
	const top = new URL("../../", import.meta.url).pathname, dir = mkdtempSync(join(tmpdir(), "knip-prod-"));
	try {
		for (const d of ["plugins/a", "tests/a"]) mkdirSync(join(dir, d), { recursive: true });
		for (const f of ["knip.config.js", "knip.production.config.js"]) copyFileSync(join(top, f), join(dir, f));
		symlinkSync(join(top, "node_modules"), join(dir, "node_modules"));
		for (const [f, text] of Object.entries({ "package.json": '{"type":"module","scripts":{"test":"node --test"}}', "plugins/a/index.ts": 'import "./used.ts";\n', "plugins/a/used.ts": "export {};\n", "plugins/a/dead.ts": "export const x = 1;\n", "tests/a/dead.test.mjs": 'import "../../plugins/a/dead.ts";\n' })) writeFileSync(join(dir, f), text);
		assert.deepEqual(testOnlyFiles(dir), ["plugins/a/dead.ts"]);
	} finally { rmSync(dir, { recursive: true, force: true }); }
});
