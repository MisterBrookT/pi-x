// @area 4u @speed commit
// brook 2026-12: "mlinfra is renaming ~/.mlkit to ~/.mlinfra; migrate-state refuses while phi's plists name the old path."
// The proactive plist and its installer source net-init.sh from ~/.mlinfra first, ~/.mlkit second, and name .mlkit nowhere else.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const FALLBACK = 'for f in "$HOME/.mlinfra/net-init.sh" "$HOME/.mlkit/net-init.sh"; do [ -f "$f" ]';
for (const f of ["scripts/dev.brook.phi-proactive.plist", "scripts/phi-proactive-app/install.sh"]) {
	test(`${f}: .mlkit only as the fallback`, () => {
		const s = readFileSync(f, "utf8").replaceAll("\\", "");
		assert.ok(s.includes(FALLBACK), "has the fallback");
		const rest = s.replace(FALLBACK, "").split("\n").filter(l => !/^\s*(<!--|#)/.test(l)).join("\n");
		assert.doesNotMatch(rest, /\.mlkit/);
	});
}
