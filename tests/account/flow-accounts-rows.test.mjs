// @area models @speed commit
// @passes-on-base config PR 2a: fixture moved from the old accounts.json/knobs form to config.json (strict schema), behavior unchanged
// Migration step 3: plugins/account owns the phone rows (rows) and the usage refresh (refreshAll); the old phi-anthropic
// paths call into it (brook 11-09: the old accountkit.ts re-export shim is gone).
import "./phi-host.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { seed } from "../helpers/phi-state.mjs";
const T = mkdtempSync(join(tmpdir(), "rows-")); process.env.PHI_HOME = T; process.env.PHI_AGY = ""; process.env.PHI_HELM_SESSIONS = join(T, "helm");
const K = await import("../../plugins/account/accounts.ts");
await import("../../plugins/account/hub.ts"); // binds phi's store
const { accountRows } = await import("../../plugins/account/account-rows.ts");

test("accounts rows: % left, state, never a token; the hub gives the same rows", () => {
	writeFileSync(join(T, "config.json"), JSON.stringify({ accounts: [{ id: "own", label: "Own" }, { id: "gone", label: "Gone", disabled: true }, { id: "crew", label: "D", provider: "codex" }] }));
	const now = 2e12;
	seed(T, "accounts-usage.json", { own: { left: 40, checkedAt: now - 60_000, coolUntil: now + 1000 }, crew: { left: 90, checkedAt: now - 3600_000 } });
	const r = K.rows(now);
	assert.deepEqual(r.map(x => [x.id, x.left, x.state]), [["own", 40, "ok"], ["crew", 90, K.ready({ id: "crew", provider: "codex" }) ? "stale" : "signedOut"]]);
	assert.equal(r[0].resting, undefined, "an old rest time is not shown: failures live in the route log");
	// The signIn line names the hub token's file (read at click time), never a token value (brook 12-19, phi#87).
	assert.ok(!JSON.stringify(r.map(({ signIn: _, ...x }) => x)).match(/token|secret|sk-/i));
	for (const x of r) if (x.signIn) assert.match(x.signIn.replace("$(cat ~/.pi/agent/phi-remote/token)", ""), /^(?!.*(token|secret|sk-))/i);
	assert.deepEqual(accountRows(now), r, "no failure on record: the hub adds nothing");
});

