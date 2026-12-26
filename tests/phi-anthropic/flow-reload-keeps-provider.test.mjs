// @area models @speed commit
// @passes-on-base it reads the names from provider-ids.ts, so it passes under either set; provider-ids.test.mjs pins the new names
// brook 2026-12-09: "Find the root cause: why a reload leaves a session on 'anthropic' ... Add a test reproducing the reload."
// phi-3 was restarted onto a new release (`pi --session <file>`). Pi restored the model before phi-anthropic's auth
// check ran, fell back to the built-in `anthropic` twin, and every turn then failed on its expired OAuth refresh token.
// At session_start a session on `anthropic` whose last model_change names phi-anthropic (same id) moves back.
import test from "node:test";
import assert from "node:assert/strict";
import { createJiti } from "jiti";
import { PROVIDERS } from "../../plugins/shared/provider-ids.ts";

const CLAUDE = PROVIDERS.anthropic.current;

const { moveRetiredProvider, lostPickTarget } = await createJiti(import.meta.url).import("../../plugins/phi-anthropic/index.ts");
const pick = (provider, modelId) => ({ type: "model_change", provider, modelId });
const reply = provider => ({ type: "message", message: { role: "assistant", provider, model: "claude-opus-5-5" } });

test(`a restart that fell back to built-in anthropic moves back to ${CLAUDE}, after its auth check runs`, async () => {
  const set = [], notes = [];
  let authed = false;
  const pi = { setModel: async m => { if (m.provider === CLAUDE && !authed) return false; set.push(`${m.provider}/${m.id}`); return true; } };
  const ctx = {
    model: { provider: "anthropic", id: "claude-opus-5-5" },
    // The branch after the restart: phi-anthropic pick, then failed turns on the fallback.
    sessionManager: { getBranch: () => [pick(CLAUDE, "claude-opus-5-5"), reply(CLAUDE), reply("anthropic")] },
    modelRegistry: { find: (p, id) => ({ provider: p, id }), hasConfiguredAuth: () => authed, refresh: async () => { authed = true; } },
    ui: { notify: t => notes.push(t) },
  };
  await moveRetiredProvider(pi, ctx);
  assert.deepEqual(set, [`${CLAUDE}/claude-opus-5-5`]);
  assert.match(notes[0], new RegExp(`anthropic to ${CLAUDE}`));
});

test("a deliberate pick of built-in anthropic stays", () => {
  const model = { provider: "anthropic", id: "claude-opus-5-5" };
  assert.equal(lostPickTarget(model, [pick(CLAUDE, "claude-opus-5-5"), pick("anthropic", "claude-opus-5-5")]), undefined);
  assert.equal(lostPickTarget(model, []), undefined);
  assert.equal(lostPickTarget({ provider: "anthropic", id: "claude-opus-4-8" }, [pick(CLAUDE, "claude-opus-5-5")]), undefined);
  assert.equal(lostPickTarget(model, [pick(CLAUDE, "claude-opus-5-5")]), "claude-opus-5-5");
});
