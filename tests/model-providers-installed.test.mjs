// @area models @speed fast
// brook 11-04: pix-claude-cli is gone; Opus runs only through pix-anthropic (direct). This loads brook's real installed
// config (settings, packages, extensions) through pi's own services and resolvers. In a session, `/model <name>` matches
// against the scoped models (settings.enabledModels) first, so that list must give a bare claude-opus-5-5 to pix-anthropic.
import test from "node:test";
import assert from "node:assert/strict";
import { homedir } from "node:os";
import { join } from "node:path";
import { existsSync } from "node:fs";
import { createAgentSessionServices, resolveCliModel, resolveModelScopeWithDiagnostics } from "@earendil-works/pi-coding-agent";

const agentDir = join(homedir(), ".pi/agent");
test("installed Pi: no pix-claude-cli models; a bare claude-opus-5-5 resolves to pix-anthropic", { skip: !existsSync(join(agentDir, "settings.json")) && "no installed Pi config", timeout: 60_000 }, async () => {
  const services = await createAgentSessionServices({ cwd: homedir(), agentDir });
  const rt = services.modelRuntime, s = services.settingsManager;
  const models = rt.getModels();
  assert.deepEqual(models.filter(m => m.provider === "pix-claude-cli").map(m => m.id), [], "no pix-claude-cli entries");
  assert.ok(models.some(m => m.provider === "pix-anthropic" && m.id === "claude-opus-5-5"), "pix-anthropic serves Opus 5.5");
  // The default provider is the user's own setting (now pix-codex) and not part of this rule.
  const { scopedModels } = await resolveModelScopeWithDiagnostics(s.getEnabledModels() ?? [], rt);
  assert.deepEqual(scopedModels.filter(x => x.model.provider === "pix-claude-cli"), []);
  // pix arch step 3b (brook 11-10): enabledModels is ["pix-auto/auto"]: Auto is the one scoped model, model_select snaps back
  // to it, and Auto routes Opus through pix-anthropic. So no bare-id lookup can land on pix-claude-cli.
  assert.deepEqual(scopedModels.map(x => `${x.model.provider}/${x.model.id}`), ["pix-auto/auto"]);
  const r = resolveCliModel({ cliModel: "pix-anthropic/claude-opus-5-5", modelRuntime: rt });
  assert.equal(r.error, undefined);
  assert.equal(`${r.model?.provider}/${r.model?.id}`, "pix-anthropic/claude-opus-5-5");
});

test("a session still on pix-claude-cli moves to pix-anthropic with the same model at session start; others are left alone", async () => {
  const { createJiti } = await import("jiti");
  const { moveRetiredProvider, retiredTarget } = await createJiti(import.meta.url).import("../plugins/pix-anthropic/index.ts");
  assert.equal(retiredTarget({ provider: "pix-claude-cli", id: "claude-opus-5-5" }), "claude-opus-5-5");
  assert.equal(retiredTarget({ provider: "pix-codex", id: "gpt-6.1-sol" }), undefined);
  assert.equal(retiredTarget({ provider: "pix-claude-cli", id: "no-such-model" }), undefined, "unknown model: leave it, never crash the turn");
  const set = [], notes = [];
  const pi = { setModel: async m => { set.push(`${m.provider}/${m.id}`); return true; } };
  const ctx = m => ({ model: m, modelRegistry: { find: (p, id) => ({ provider: p, id }) }, ui: { notify: t => notes.push(t) } });
  await moveRetiredProvider(pi, ctx({ provider: "pix-claude-cli", id: "claude-opus-5-5" }));
  await moveRetiredProvider(pi, ctx({ provider: "pix-anthropic", id: "claude-opus-5-5" }));
  await moveRetiredProvider(pi, ctx(undefined));
  assert.deepEqual(set, ["pix-anthropic/claude-opus-5-5"]);
  assert.match(notes[0], /pix-claude-cli \(retired\)/);
});
