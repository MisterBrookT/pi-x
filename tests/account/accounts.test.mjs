// @area models @speed commit
// @passes-on-base config PR 2a: fixture moved from the old accounts.json/knobs form to config.json (strict schema), behavior unchanged
import "./phi-host.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { accounts as claudeAccounts, inventory } from "../../plugins/account/accounts.ts";
import { isOAuthOrganizationDenied } from "../../plugins/shared/route-outcome.ts";
import { seed } from "../helpers/phi-state.mjs";
process.env.PHI_HOME = mkdtempSync(join(tmpdir(), "accountkit-test-"));
// Health now intentionally survives requests; unrelated cases must not share denial state.
test.beforeEach(() => seed(process.env.PHI_HOME, "accounts-health.json", {}));

const denied = JSON.stringify({ error: { type: "permission_error", details: { error_code: "oauth_not_allowed_for_organization" } } });
const accounts = [{ id: "a", label: "A" }, { id: "b", label: "B" }];

test("org OAuth denial is not quota or a generic permission error", () => {
  assert.ok(isOAuthOrganizationDenied(403, denied));
  assert.equal(isOAuthOrganizationDenied(403, '{"error":{"type":"permission_error"}}'), false);
});

test("Codex inventory entries are never Claude accounts", () => {
  writeFileSync(join(process.env.PHI_HOME, "config.json"), JSON.stringify({ accounts: [{ id: "own", label: "Claude" }, { id: "gpt", label: "GPT", provider: "codex", dir: process.env.PHI_HOME }] }));
  assert.deepEqual(inventory().map(a => a.id), ["own", "gpt"]);
  assert.deepEqual(claudeAccounts().map(a => a.id), ["own"]);
});

