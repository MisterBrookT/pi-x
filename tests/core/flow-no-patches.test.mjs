// @area tools @speed commit
// brook 2026-12-11: "every extra extension like subagents should move to phi-brook": these cases moved from phi's tests/core/flow-no-patches.test.mjs with the plugins they test.
// @passes-on-base repo split 3b (2026-12-10): personal-plugin cases moved to phi-personal; the base cases are unchanged
// brook 11-21 (via 4u): "no patches on node_modules; either use upstream as-is or own the code in packages/."
// pi-subagents and pi-computer-use are Phi's own copies (plugins/subagents/backend, plugins/computer); pi-vcc stays a plain
// upstream dependency. Upgrades are a merge we choose, never automatic.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const root = new URL("../..", import.meta.url).pathname;
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));


test("subagents load from Phi's own packages, not node_modules", () => {
	assert.equal(pkg.dependencies["pi-subagents"], undefined);
	assert.ok(!(pkg.bundledDependencies ?? []).includes("pi-subagents"));
	assert.match(readFileSync(join(root, "plugins/subagents/index.ts"), "utf8"), /from "\.\/backend\/index\.js"/);
	assert.ok(existsSync(join(root, "plugins/subagents/backend/LICENSE")), "subagents keeps its LICENSE");
	assert.match(readFileSync(join(root, "plugins/subagents/README.md"), "utf8"), /LICENSE|pi-subagents/);
});




