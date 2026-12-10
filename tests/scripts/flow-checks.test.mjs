// @area tools @speed pr
// brook 2026-12-10: "phi-personal checks: reuse the base's lint (eslint config), knip, type baseline and file-size checks
// by importing them from the pinned base, so there's one source, not copies. Add them to its CI and pre-commit."
// Rule: the configs here only point at the pinned base's; the base's scripts/checks.mjs passes on this repo's own files
// against its baselines (eslint-suppressions.json, tests/{file-size,knip,types}-baseline.json).
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../..", import.meta.url));
const read = f => readFileSync(root + f, "utf8");

test("lint, knip and tsconfig come from the pinned base", () => {
	assert.match(read("eslint.config.mjs"), /from "@brooktang\/pi-x\/eslint\.config\.mjs"/);
	assert.match(read("knip.config.js"), /node_modules\/@brooktang\/pi-x\/knip\.json/);
	assert.match(read("tsconfig.json"), /"extends": "\.\/node_modules\/@brooktang\/pi-x\/tsconfig\.json"/);
	assert.match(read(".githooks/pre-commit"), /node_modules\/@brooktang\/pi-x\/scripts\/checks\.mjs/);
	assert.match(read(".github/workflows/test.yml"), /node_modules\/@brooktang\/pi-x\/scripts\/checks\.mjs/);
});

test("the base's four checks pass on this repo", () => {
	const r = spawnSync(process.execPath, ["node_modules/@brooktang/pi-x/scripts/checks.mjs"], { cwd: root, encoding: "utf8" });
	assert.equal(r.status, 0, r.stdout + r.stderr);
});
