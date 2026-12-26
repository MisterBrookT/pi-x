// @area models @speed pr
// @passes-on-base it reads the names from provider-ids.ts, so it passes under either set; provider-ids.test.mjs pins the new names
// brook 11-04: phi-claude-cli is gone; Opus runs only through phi-anthropic (direct).
import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { noClaudeLogin } from "./fake-claude-login.mjs";
import { PROVIDERS } from "../../plugins/shared/provider-ids.ts";

const CLAUDE = PROVIDERS.anthropic.current, CODEX = PROVIDERS.codex.current;

// Never real credentials: an empty Phi home and a keychain that has no login.
process.env.PHI_HOME = mkdtempSync(join(tmpdir(), "phi-installed-"));
noClaudeLogin(process.env.PHI_HOME);

test(`a session still on phi-claude-cli moves to ${CLAUDE} with the same model at session start; others are left alone`, async () => {
  const { createJiti } = await import("jiti");
  const { moveRetiredProvider, retiredTarget } = await createJiti(import.meta.url).import("../../plugins/phi-anthropic/index.ts");
  assert.equal(retiredTarget({ provider: "phi-claude-cli", id: "claude-opus-5-5" }), "claude-opus-5-5");
  assert.equal(retiredTarget({ provider: CODEX, id: "gpt-6.1-sol" }), undefined);
  assert.equal(retiredTarget({ provider: "phi-claude-cli", id: "no-such-model" }), undefined, "unknown model: leave it, never crash the turn");
  const set = [], notes = [];
  const pi = { setModel: async m => { set.push(`${m.provider}/${m.id}`); return true; } };
  const ctx = m => ({ model: m, modelRegistry: { find: (p, id) => ({ provider: p, id }) }, ui: { notify: t => notes.push(t) } });
  await moveRetiredProvider(pi, ctx({ provider: "phi-claude-cli", id: "claude-opus-5-5" }));
  await moveRetiredProvider(pi, ctx({ provider: CLAUDE, id: "claude-opus-5-5" }));
  await moveRetiredProvider(pi, ctx(undefined));
  assert.deepEqual(set, [`${CLAUDE}/claude-opus-5-5`]);
  assert.match(notes[0], /phi-claude-cli \(retired\)/);
});
