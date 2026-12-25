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
	const ci = read(".github/workflows/test.yml"), own = ci.slice(ci.indexOf("\n  shard:"), ci.indexOf("\n  phi:")), phi = ci.slice(ci.indexOf("\n  phi:"), ci.indexOf("\n  test:"));
	assert.doesNotMatch(own, /MisterBrookT\/phi|link-base|path: \.base/);
	for (const s of ["npm run test:standalone", "node scripts/checks.mjs\n", "node scripts/checks.mjs eslint-typed", "scripts/test.mjs --own"]) assert.ok(own.includes(s), s);
	assert.match(phi, /repository: MisterBrookT\/phi\n\s+ref: main\n/, "the pair a release would take");
	assert.ok(phi.includes("npm run link-base") && phi.includes("scripts/test.mjs --phi"));
	assert.ok(ci.includes("needs: [shard, phi]"));
});
