// brook 11-10: "can we add tests. so that migrating guarantee, ui behavior not changed?" (plan ~/Desktop/phi-remote-layout.md, step B).
// @area ui-phone @speed commit
// Replaces the byte-hash test (pieces moved into core/ and features/<name>/, so bytes stop being the guard; tests/ui-net-* are).
// build must use every piece under plugins/remote/web exactly once, and features.json must list every feature, all on by default.
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const WEB = fileURLToPath(new URL("../../../plugins/remote/web/", import.meta.url));
const PLUGINS = fileURLToPath(new URL("../../../plugins/", import.meta.url));
// Base pieces under plugins/remote/web; a plugin's under plugins/<name>/web (its web.ts), named from plugins/.
const onDisk = [...readdirSync(WEB, { recursive: true }).filter(f => /\/(css|js)\/[^/]+\.ts$/.test(f)),
	...readdirSync(PLUGINS).filter(p => p !== "remote").flatMap(p => { try { return readdirSync(`${PLUGINS}${p}/web`, { recursive: true }).filter(f => /^(css|js)\/[^/]+\.ts$/.test(f)).map(f => `${p}/web/${f}`); } catch { return []; } })].sort();
const features = JSON.parse(readFileSync(WEB + "features.json", "utf8"));


// brook 2026-12-09 (refactor phase 2b): "add the web-piece half of the plugin API so remote/web/features/foryou moves into
// plugins/foryou (remote no longer hard-wires it)". A plugin's web.ts exports its pieces, each placed right after a named
// base piece; the base names no personal plugin, and switching foryou off in features.json leaves its pieces out.
test("4u's phone pieces come from plugins/foryou/web.ts; the base page names no 4u piece", async () => {
	assert.doesNotMatch(readFileSync(WEB + "pieces.ts", "utf8"), /foryou/);
	assert.equal(readdirSync(WEB + "features").includes("foryou"), false);
	const { web } = await import("../../../plugins/foryou/web.ts");
	const { buildPage, withPlugins, remoteV2Html } = await import("../../../plugins/remote/web/build.ts");
	// brook 12-19: 4u's new-page pieces (after a term/ piece) join /v2/, not today's page.
	const off = buildPage({ ...features, foryou: false }), on = buildPage() + remoteV2Html;
	for (const p of [...web.css, ...web.js]) { assert.ok(on.includes(p.text), p.file); assert.ok(!off.includes(p.text), p.file); }
	assert.deepEqual(withPlugins([["core", "a", "A"], ["core", "b", "B"]], [{ feature: "x", file: "x1", after: "a", text: "X1" }, { feature: "x", file: "x2", after: "a", text: "X2" }]).map(p => p[1]), ["a", "x1", "x2", "b"]);
	assert.throws(() => withPlugins([["core", "a", "A"]], [{ feature: "x", file: "x1", after: "nope", text: "" }]), /no base piece nope/);
});
