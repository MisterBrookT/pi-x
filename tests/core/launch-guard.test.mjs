// @area 4u @speed commit
// @passes-on-base only the /rc call and option names changed for phi-rc transports (tests/remote/transports/index.test.mjs carries the rule)
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, utimesSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { autoLaunchAllowed, recordRegistered } from "../../plugins/core/launch-guard.ts";
import { startForYou } from "../../plugins/foryou/proactive-store.ts";

const H = 3_600_000;
const fresh = t => { const d = mkdtempSync(join(tmpdir(), "phi-guard-")); t.after(() => rmSync(d, { recursive: true, force: true, maxRetries: 5 })); return d; };
const pastList = (dir, ids, at) => { const f = join(dir, "registered.json"); writeFileSync(f, JSON.stringify({ ids })); utimesSync(f, at / 1000, at / 1000); };


test("startForYou does not launch when the guard holds it", async () => {
  let launched = 0;
  await assert.rejects(startForYou("hi", { mode: "1", launch: async () => { launched++; }, allowed: () => false }));
  await startForYou("hi", { mode: "1", launch: async () => { launched++; }, allowed: () => true });
  assert.equal(launched, 1);
});
