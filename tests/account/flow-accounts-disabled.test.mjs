// @area models @speed commit
// @passes-on-base the account pin (route) fields were dropped from fixtures; behavior unchanged
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as kit from "../../plugins/account/accounts.ts";

const originalHome = process.env.PHI_HOME;
test.beforeEach(t => {
  const home = mkdtempSync(join(tmpdir(), "accountkit-disabled-")); process.env.PHI_HOME = home;
  t.after(() => { rmSync(home, { recursive: true, force: true, maxRetries: 5 }); if (originalHome === undefined) delete process.env.PHI_HOME; else process.env.PHI_HOME = originalHome; });
  writeFileSync(join(home, "accounts.json"), JSON.stringify({ band: 25, extra: "preserve", accounts: [{ id: "blocked", label: "Blocked", disabled: true, disabledReason: "oauth_org_denied" }, { id: "ok", label: "Working" }, { id: "gpt", label: "GPT", provider: "codex", dir: home }] }));
  kit.recordUsage("blocked", { left: 99 }); kit.recordUsage("ok", { left: 30 });
});

test("disabled accounts stay visible in generic inventory and Claude compatibility accessor, but never route", () => {
  assert.deepEqual(kit.inventory().map(a => a.id), ["blocked", "ok", "gpt"]);
  assert.deepEqual(kit.accounts().map(a => a.id), ["blocked", "ok"]);
  assert.equal(kit.ready(kit.accounts()[0]), false);
  assert.deepEqual(kit.accounts().filter(a => kit.routable(a)).map(a => a.id), ["ok"]);
});

test("a disabled account is never the one a session last used", () => {
  kit.recordAccountUsed("s", "blocked");
  assert.equal(kit.lastAccountUsed("s"), undefined);
});

