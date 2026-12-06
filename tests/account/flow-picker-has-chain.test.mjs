// @area models @speed commit
// brook 11-12: Claude, GPT and DeepSeek defaults must be in the model picker so he can switch by hand when one errors.
import test from "node:test"; import assert from "node:assert/strict"; import { readFileSync } from "node:fs"; import { join } from "node:path";
import { DEFAULT_CHAIN } from "../../plugins/account/chain.ts";
test("every DEFAULT_CHAIN model is in enabledModels, after Auto", t => {
  let s; try { s = JSON.parse(readFileSync(join(process.env.HOME, ".pi/agent/settings.json"), "utf8")); } catch { return t.skip("no settings"); }
  assert.equal(s.enabledModels[0], "phi-auto/auto");
  for (const m of DEFAULT_CHAIN) assert.ok(s.enabledModels.includes(m), `${m} missing from picker`);
});
