// @area account @speed commit
// @passes-on-base 2026-12-26: the two-version case only pins what the catalog fix of 12-25 does; the failing-first checks are tests/health/old-versions.test.mjs and tests/update/update.test.mjs
// tools 2026-12-25: "since the switch every role runs Opus 5.5, not 5.6": pi-x's own pi-ai was older than the running Pi's. The
// catalog must come from the Pi that loads pi-x, whatever pi-ai pi-x carries itself.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { catalogDirs, piCatalog } from "../../plugins/shared/pi-catalog.ts";

/** A made-up install: <root>/node_modules/@earendil-works/pi-ai with a catalog, and a script beside it like Pi's cli.js. */
function install(root, ids) {
	const ai = join(root, "node_modules/@earendil-works/pi-ai"), data = join(ai, "dist/providers/data");
	mkdirSync(data, { recursive: true }); mkdirSync(join(root, "dist"), { recursive: true });
	writeFileSync(join(ai, "package.json"), JSON.stringify({ name: "@earendil-works/pi-ai", version: "9.0.0", type: "module", exports: { ".": "./x.js" } }));
	writeFileSync(join(data, "anthropic.json"), JSON.stringify({ g: Object.fromEntries(ids.map(id => [`chat:${id}`, { id }])) }));
	writeFileSync(join(root, "dist/cli.js"), ""); writeFileSync(join(root, "package.json"), JSON.stringify({ name: "x", type: "module" }));
	return join(root, "dist/cli.js");
}

test("two Pi versions side by side: each offers only the models it can run, whichever is newer (VS Code's own Pi, 2026-12-26)", () => {
	const base = mkdtempSync(join(tmpdir(), "catalog-two-")), old = install(join(base, "old"), ["claude-opus-5-5"]), now = install(join(base, "new"), ["claude-opus-5-5", "claude-opus-5-6"]);
	const offered = (running, other) => piCatalog("anthropic", catalogDirs(running, `file://${other}`)).map(m => m.id);
	assert.deepEqual(offered(old, now), ["claude-opus-5-5"]); assert.deepEqual(offered(now, old), ["claude-opus-5-5", "claude-opus-5-6"]);
});

test("the running Pi's catalog wins over an older one pi-x carries", () => {
	const base = mkdtempSync(join(tmpdir(), "catalog-")), pi = install(join(base, "pi"), ["claude-opus-5-5", "claude-opus-5-6"]), own = install(join(base, "pix"), ["claude-opus-5-5"]);
	// Pi runs through a link on PATH, as brook's /opt/homebrew/bin/pi does (the first fix missed that).
	const bin = join(base, "bin/pi"); mkdirSync(join(base, "bin")); symlinkSync(pi, bin);
	const dirs = catalogDirs(bin, `file://${own}`);
	assert.equal(dirs.length, 2); assert.deepEqual(piCatalog("anthropic", dirs).map(m => m.id), ["claude-opus-5-5", "claude-opus-5-6"]);
	assert.deepEqual(piCatalog("anthropic", catalogDirs(join(base, "nowhere/cli.js"), `file://${own}`)).map(m => m.id), ["claude-opus-5-5"], "pi-x's own when Pi's cannot be found");
});
