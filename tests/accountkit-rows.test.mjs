// Migration step 3: accountkit owns the phone rows (rows) and the usage refresh (refreshAll); the old pix-anthropic
// paths are thin shims so every import keeps working.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const T = mkdtempSync(join(tmpdir(), "rows-")); process.env.PIX_HOME = T; process.env.PIX_HELM_SESSIONS = join(T, "helm");
const K = await import("../packages/accountkit/index.ts");
const hub = await import("../plugins/pix-anthropic/accounts-hub.ts");
const shim = await import("../plugins/pix-anthropic/accountkit.ts");

test("accountkit.rows: % left, state, retry, never a token; the hub and the shim give the same rows", () => {
	writeFileSync(join(T, "accounts.json"), JSON.stringify({ accounts: [{ id: "own", label: "Own" }, { id: "gone", label: "Gone", disabled: true }, { id: "crew", label: "D", provider: "codex" }] }));
	const now = 2e12;
	writeFileSync(join(T, "accounts-usage.json"), JSON.stringify({ own: { left: 40, checkedAt: now - 60_000, coolUntil: now + 1000 }, crew: { left: 90, checkedAt: now - 3600_000 } }));
	const r = K.rows(now);
	assert.deepEqual(r.map(x => [x.id, x.left, x.state]), [["own", 40, "ok"], ["crew", 90, K.ready({ id: "crew", provider: "codex" }) ? "stale" : "signedOut"]]);
	assert.equal(r[0].resting, true);
	assert.ok(!JSON.stringify(r).match(/token|secret|sk-/i));
	assert.deepEqual(hub.accountRows(now), r); assert.equal(shim.rows, K.rows);
});

test("refreshAll lives in accountkit; pix-anthropic's pollAccountUsage is a shim to it", async () => {
	assert.equal(typeof K.refreshAll, "function");
	const src = (await import("node:fs")).readFileSync(new URL("../plugins/pix-anthropic/account-usage.ts", import.meta.url), "utf8");
	assert.match(src, /refreshAll\(signal, readClaudeToken\)/);
	const ac = new AbortController(); ac.abort();
	await assert.rejects(K.refreshAll(ac.signal, async () => "x"));
});
