// @area tools @speed commit
// brook 2026-12-11: "every extra extension like subagents should move to phi-brook": these cases moved from phi's tests/core/flow-data-principle.test.mjs with the plugins they test.
// @passes-on-base repo split 3b (2026-12-10): personal-plugin cases moved to phi-personal; the base cases are unchanged
// brook 2026-11-20 (approved, docs/data-model.md top): "Hand-edited -> one config file. Everything code writes -> SQLite db."
// One hand-edited ~/.phi/config.json (knobs, models, accounts list, routing spec, remote). brook 12-06: no account pin; the
// old knobs.json/accounts.json fold is gone (config PR 2: one schema, a one-time scripts/migrate-config.mjs). Code-written
// state in ~/.phi/phi.db kv/log: account usage/health/session records, route printout, mac controls, talk queues, cache
// watch, fast/footer/tools toggles. brook 12-09 (refactor phase 2b): the old-file migration is deleted; old files are ignored.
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
w(join(H, "accounts-usage.json"), { a: { left: 40, checkedAt: 1 } }); // an old file: never read
db.kvSet("accounts-usage", { a: { left: 41, checkedAt: 1 } });
db.kvSet("accounts-health", { a: { status: 200, reason: "ok", at: 1 } });
db.kvSet("session-accounts", { s1: { active: "a", at: 1 } });



// brook 2026-12-06 (config PR 2, item 7): kv "fast" is a plain boolean; the old {enabled} object is rewritten on first read.
test("kv fast is a boolean", async () => {
	db.kvSet("fast", { enabled: true });
	const { default: fastMode } = await jiti.import("../../plugins/fast-mode/index.ts");
	const { hostEvents } = await import("../helpers/host-events.mjs");
	const on = {}; fastMode({ on: (e, h) => { on[e] = h; }, registerCommand() {}, registerTool() {}, events: hostEvents() });
	await on.session_start?.({}, { hasUI: false, ui: { notify() {}, setStatus() {} }, model: undefined });
	assert.equal(db.kvGet("fast"), true);
});
