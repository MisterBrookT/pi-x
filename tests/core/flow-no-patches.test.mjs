// @area tools @speed commit
// brook 2026-12-11: "every extra extension like subagents should move to phi-brook": these cases moved from phi's tests/core/flow-no-patches.test.mjs with the plugins they test.
// @passes-on-base repo split 3b (2026-12-10): personal-plugin cases moved to phi-personal; the base cases are unchanged
// brook 11-21 (via 4u): "no patches on node_modules; either use upstream as-is or own the code in packages/."
// brook 2026-12-15: pi-subagents is the plain npm package again, exact pin, no patch; Phi changes it only from its wrapper
// (plugins/subagents). pi-computer-use is Phi's own copy (plugins/computer); pi-vcc stays a plain
// upstream dependency. Upgrades are a merge we choose, never automatic.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const root = new URL("../..", import.meta.url).pathname;
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));


test("pi-subagents is the npm package, pinned exactly, loaded by the wrapper, with no patch", () => {
	assert.equal(pkg.dependencies["pi-subagents"], "0.87.0");
	assert.match(readFileSync(join(root, "plugins/subagents/index.ts"), "utf8"), /from "pi-subagents"/);
	assert.ok(!existsSync(join(root, "plugins/subagents/backend")), "no vendored copy");
	assert.ok(!existsSync(join(root, "patches")), "no patch-package patches");
	assert.equal(pkg.scripts.postinstall, undefined, "installing Pi extensions must not link the Phi app");
	assert.equal(pkg.name, "@brooktang/pi-extensions");
	assert.match(pkg.phi.base, /^git\+https:\/\/github\.com\/MisterBrookT\/phi\.git#[0-9a-f]{40}$/);
	const lock = JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8"));
	assert.ok(!lock.packages["node_modules/@brooktang/pi-x"], "no transitive app install");
});




