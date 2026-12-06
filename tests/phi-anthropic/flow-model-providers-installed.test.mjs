// @area models @speed ci
// brook 11-04: phi-claude-cli is gone; Opus runs only through phi-anthropic (direct). This loads brook's real installed
// config (settings, packages, extensions) through pi's own services and resolvers. In a session, `/model <name>` matches
// against the scoped models (settings.enabledModels) first, so that list must give a bare claude-opus-5-5 to phi-anthropic.
import test from "node:test";
import assert from "node:assert/strict";
import { homedir } from "node:os";
import { join } from "node:path";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { noClaudeLogin } from "./fake-claude-login.mjs";
import { createAgentSessionServices, resolveCliModel, resolveModelScopeWithDiagnostics } from "@earendil-works/pi-coding-agent";

const agentDir = join(homedir(), ".pi/agent");
// Real installed config, never real credentials: an empty Phi home and a keychain that has no login.
process.env.PHI_HOME = mkdtempSync(join(tmpdir(), "phi-installed-"));
noClaudeLogin(process.env.PHI_HOME);
test("installed Pi: no phi-claude-cli models; a bare claude-opus-5-5 resolves to phi-anthropic", { skip: !existsSync(join(agentDir, "settings.json")) && "no installed Pi config", timeout: 60_000 }, async () => {
  const services = await createAgentSessionServices({ cwd: homedir(), agentDir });
  const rt = services.modelRuntime, s = services.settingsManager;
  const models = rt.getModels();
  assert.deepEqual(models.filter(m => m.provider === "phi-claude-cli").map(m => m.id), [], "no phi-claude-cli entries");
  assert.ok(models.some(m => m.provider === "phi-anthropic" && m.id === "claude-opus-5-5"), "phi-anthropic serves Opus 5.5");
  // The default provider is the user's own setting (now phi-codex) and not part of this rule.
  const { scopedModels } = await resolveModelScopeWithDiagnostics(s.getEnabledModels() ?? [], rt);
  assert.deepEqual(scopedModels.filter(x => x.model.provider === "phi-claude-cli"), []);
  // brook 11-12 "dont lock, i can select other model": no snap-back, so other scoped models may follow; Auto stays first,
  // so a new session starts on it, and Auto routes Opus through phi-anthropic.
  assert.equal(scopedModels[0] && `${scopedModels[0].model.provider}/${scopedModels[0].model.id}`, "phi-auto/auto");
  const r = resolveCliModel({ cliModel: "phi-anthropic/claude-opus-5-5", modelRuntime: rt });
  assert.equal(r.error, undefined);
  assert.equal(`${r.model?.provider}/${r.model?.id}`, "phi-anthropic/claude-opus-5-5");
});

test("a session still on phi-claude-cli moves to phi-anthropic with the same model at session start; others are left alone", async () => {
  const { createJiti } = await import("jiti");
  const { moveRetiredProvider, retiredTarget } = await createJiti(import.meta.url).import("../../plugins/phi-anthropic/index.ts");
  assert.equal(retiredTarget({ provider: "phi-claude-cli", id: "claude-opus-5-5" }), "claude-opus-5-5");
  assert.equal(retiredTarget({ provider: "phi-codex", id: "gpt-6.1-sol" }), undefined);
  assert.equal(retiredTarget({ provider: "phi-claude-cli", id: "no-such-model" }), undefined, "unknown model: leave it, never crash the turn");
  const set = [], notes = [];
  const pi = { setModel: async m => { set.push(`${m.provider}/${m.id}`); return true; } };
  const ctx = m => ({ model: m, modelRegistry: { find: (p, id) => ({ provider: p, id }) }, ui: { notify: t => notes.push(t) } });
  await moveRetiredProvider(pi, ctx({ provider: "phi-claude-cli", id: "claude-opus-5-5" }));
  await moveRetiredProvider(pi, ctx({ provider: "phi-anthropic", id: "claude-opus-5-5" }));
  await moveRetiredProvider(pi, ctx(undefined));
  assert.deepEqual(set, ["phi-anthropic/claude-opus-5-5"]);
  assert.match(notes[0], /phi-claude-cli \(retired\)/);
});
