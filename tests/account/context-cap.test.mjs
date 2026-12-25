// @area models @speed commit
// @passes-on-base moved from tests/account/chain.test.mjs (the catalog-wide 220K assertion), behaviour unchanged
// Restored 2026-12-16: "never just drop a test. If the cap still applies to scoped models, restore the assertion, moved to
// context-cap's test, with a temp agent dir whose enabledModels lists the models, hermetic." Every scoped model read
// through the catalog is min(real window, limit); an unscoped model keeps its own window.
import "./phi-host.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const agent = process.env.PI_CODING_AGENT_DIR = mkdtempSync(join(tmpdir(), "phi-cap-agent-"));
const SCOPED = [["phi-anthropic", "claude-opus-5-5", 1_000_000], ["phi-codex", "gpt-6.2-sol", 400_000], ["phi-anthropic", "claude-haiku-4-5", 128_000]];
const OUTSIDE = ["amazon-bedrock", "nova", 1_000_000];
writeFileSync(join(agent, "settings.json"), JSON.stringify({ enabledModels: SCOPED.map(([p, id]) => `${p}/${id}`) }));
const { contextLimit, installContextCap, overLimit } = await import("../../plugins/account/context-cap.ts");

test("all physical models read min(real, limit) through the catalog", () => {
	const all = [...SCOPED, OUTSIDE].map(([provider, id, contextWindow]) => ({ provider, id, contextWindow }));
	const models = { getModels: () => all.map(m => ({ ...m })), getAllModels() { return this.getModels(); } };
	const registry = { runtime: { models }, getAll: () => models.getAllModels() };
	assert.equal(installContextCap(registry), true);
	const limit = contextLimit();
	for (const m of models.getModels()) {
		const real = all.find(x => x.provider === m.provider && x.id === m.id).contextWindow;
		assert.equal(m.contextWindow, Math.min(real, limit), `${m.provider}/${m.id}`);
	}
	assert.deepEqual(overLimit(registry), []);
});

// tools 2026-12-26 (audit): the limit's file was checked once per model, thousands of times per read of the list. Rule: one list, one check.
test("a read of the model list checks the limit's file at most twice, however long the list", async () => {
	const fs = (await import("node:fs")).default, { syncBuiltinESMExports } = await import("node:module");
	const models = { getModels: () => Array.from({ length: 500 }, (_, i) => ({ provider: "made-up", id: `m${i}`, contextWindow: 1_000_000 })) };
	installContextCap({ runtime: { models } });
	const real = fs.statSync; let checks = 0;
	fs.statSync = (f, ...a) => { if (String(f).endsWith("context-limit.json")) checks++; return real(f, ...a); }; syncBuiltinESMExports();
	try { assert.ok(models.getModels().every(m => m.contextWindow === contextLimit(m, { base: 350_000, overrides: {} }))); }
	finally { fs.statSync = real; syncBuiltinESMExports(); }
	assert.ok(checks >= 1 && checks <= 2, `${checks} checks for 500 models`);
});
