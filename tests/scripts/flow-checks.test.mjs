// @area tools @speed pr
// brook 2026-12-10: "phi-personal checks: reuse the base's lint (eslint config), knip, type baseline and file-size checks
// by importing them from the pinned base, so there's one source, not copies. Add them to its CI and pre-commit."
// Rule: the configs here only point at the base's; the base's scripts/checks.mjs passes on this repo's own files
// against its baselines (eslint-suppressions.json, tests/{file-size,knip,types}-baseline.json).
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../..", import.meta.url));
const read = f => readFileSync(root + f, "utf8");

test("lint, knip and tsconfig come from the base, at phi's newest main", () => {
	assert.ok(read("eslint.config.mjs").includes("./.base/eslint.config.mjs"));
	assert.ok(read("knip.config.js").includes("./.base/knip.json"));
	assert.ok(read("tsconfig.json").includes("./.base/tsconfig.json"));
	assert.ok(read(".githooks/pre-commit").includes("node scripts/checks.mjs"));
	const ci = read(".github/workflows/test.yml");
	assert.ok(ci.includes("node scripts/checks.mjs"));
	assert.ok(ci.includes("npm run test:standalone") && ci.indexOf("npm run test:standalone") < ci.indexOf("path: .base"));
	assert.ok(ci.includes("npm run link-base"));
	assert.match(ci, /repository: MisterBrookT\/phi\n\s+ref: main\n/, "the pair a release would take");
});

test("the base's four checks pass on this repo", () => {
	const r = spawnSync(process.execPath, ["scripts/checks.mjs"], { cwd: root, encoding: "utf8" });
	assert.equal(r.status, 0, r.stdout + r.stderr);
});
