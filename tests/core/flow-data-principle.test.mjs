// @area tools @speed commit
// brook 2026-11-20 (approved, docs/data-model.md top): "Hand-edited -> one config file. Everything code writes -> SQLite db."
// One hand-edited ~/.phi/config.json (knobs, models, accounts list, routing spec, remote). brook 12-06: no account pin; the
// old knobs.json/accounts.json fold is gone (config PR 2: one schema, a one-time scripts/migrate-config.mjs). Code-written
// state in ~/.phi/phi.db kv/log: account usage/health/session records, route printout, mac controls, talk queues, cache
// watch, fast/footer/tools toggles. brook 12-09 (refactor phase 2b): the old-file migration is deleted; old files are ignored.
import "../account/phi-host.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { createJiti } from "jiti";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

const H = process.env.PHI_HOME = mkdtempSync("/tmp/phi-principle-");
process.env.PI_CODING_AGENT_DIR = mkdtempSync("/tmp/phi-principle-agent-");
const w = (f, v) => { mkdirSync(join(f, ".."), { recursive: true }); writeFileSync(f, typeof v === "string" ? v : JSON.stringify(v)); };
w(join(H, "config.json"), { knobs: { reload: { afterDeploy: "now" } }, accounts: [{ id: "a", label: "A" }] });

const jiti = createJiti(import.meta.url);
const cfg = await jiti.import("../../plugins/core/config.ts");
const db = await jiti.import("../../plugins/shared/phidb.ts");
const acc = await jiti.import("../../plugins/account/accounts.ts");
w(join(H, "accounts-usage.json"), { a: { left: 40, checkedAt: 1 } }); // an old file: never read
db.kvSet("accounts-usage", { a: { left: 41, checkedAt: 1 } });
db.kvSet("accounts-health", { a: { status: 200, reason: "ok", at: 1 } });
db.kvSet("session-accounts", { s1: { active: "a", at: 1 } });

test("one hand-edited config.json: knobs and accounts are read from it; no code-written key in it", () => {
	const c = cfg.readConfig();
	assert.equal(c.knobs.reload.afterDeploy, "now");
	assert.deepEqual(c.accounts, [{ id: "a", label: "A" }]);
	assert.equal(acc.choice, undefined); assert.equal(acc.setChoice, undefined);
	assert.equal(cfg.patchConfig, undefined, "no general config writer (brook 12-06)");
});

test("code-written state is in phi.db kv; an old file is ignored and writes never make one", () => {
	assert.equal(acc.usage().a.left, 41);
	assert.equal(acc.outcomes().a.reason, "ok");
	assert.equal(acc.sessionAccounts().s1.active, "a");
	rmSync(join(H, "accounts-usage.json"));
	acc.recordUsage("a", { left: 10 }); assert.equal(existsSync(join(H, "accounts-usage.json")), false, "writes go to the db");
});