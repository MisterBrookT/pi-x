// @area account @speed commit
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { filterModelScope, modelScope } from "../../plugins/shared/model-scope.ts";
import { installContextCap, parseContextPolicy, refresh } from "../../plugins/account/context-cap.ts";

test("Auto's production candidates preserve role order and omit manual-only models", async t => {
	const dir = mkdtempSync(join(tmpdir(), "auto-candidates-"));
	const initial = process.env.PHI_HOME;
	process.env.PHI_HOME = dir;
	t.after(() => { if (initial === undefined) delete process.env.PHI_HOME; else process.env.PHI_HOME = initial; rmSync(dir, { recursive: true, force: true }); });
	const { config } = await import("../../plugins/account/chain.ts");
	const opus = { provider: "anthropic", id: "claude-opus-5-6" };
	const available = [{ provider: "phi-codex", id: "team/model" }, { provider: "phi-anthropic", id: "alternate" }, opus];
	const scope = { patterns: ["phi-codex/team/model", "phi-anthropic/alternate", "anthropic/claude-opus-5-6"] };
	const resolved = available.map(model => ({ model }));
	const eligible = filterModelScope(available, scope, resolved);
	assert.ok(eligible.includes(opus), "signed-in native Opus 5.6 remains selectable");
	assert.ok(!filterModelScope(available.slice(0, 2), scope, resolved).includes(opus), "scope does not confer auth");
	assert.deepEqual(config(eligible).chain, [], "a missing role must not guess models");
	const file = join(dir, "models.yaml");
	writeFileSync(file, "plain:\n  - phi-codex/team/model:high\n  - phi-anthropic/alternate:low\n  - phi-codex/out-of-scope\n");
	const result = config(eligible);
	assert.deepEqual(result.chain, ["phi-codex/team/model", "phi-anthropic/alternate"]);
	assert.deepEqual(result.skipped, ["phi-codex/out-of-scope"]);
	assert.ok(!result.chain.includes("anthropic/claude-opus-5-6"), "native OAuth pick is manual-only unless a role names it");
	writeFileSync(file, "plain: malformed\n");
	const invalid = config(eligible);
	assert.match(invalid.notice, /keeping the last valid roles/);
	assert.deepEqual(invalid.chain, result.chain);
});

const model = { provider: "fixture", id: "new-registered-id" };
test("only absent scope expands to available models", t => {
	const dir = mkdtempSync(join(tmpdir(), "model-scope-")), file = join(dir, "settings.json");
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	assert.deepEqual(filterModelScope([model], modelScope(file, [])), [model]);
	for (const value of [[], ["unresolved"], false]) {
		writeFileSync(file, JSON.stringify({ enabledModels: value }));
		assert.deepEqual(filterModelScope([model], modelScope(file, [])), []);
	}
	const cliScope = modelScope(file, ["--models", "fixture/new-registered-id:high"]);
	assert.deepEqual(filterModelScope([model], cliScope, [{ model }]), [model]);
});

test("upgrade replaces an old same-base wrapper", () => {
	class Catalog {
		getModels() { return [{ provider: "fixture", id: "previously-unscoped", contextWindow: 1_000_000 }]; }
	}
	const models = new Catalog();
	models.getModels = () => Catalog.prototype.getModels.call(models);
	models[Symbol.for("phi.contextCap")] = 350_000;
	assert.equal(installContextCap({ runtime: { models } }), true);
	assert.equal(models.getModels()[0].contextWindow, 350_000);
});

test("an active model follows hot overrides and never exceeds a shrunk native window", t => {
	const dir = mkdtempSync(join(tmpdir(), "context-policy-"));
	const initial = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = dir;
	t.after(() => { if (initial === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = initial; rmSync(dir, { recursive: true, force: true }); });
	const file = join(dir, "context-limit.json");
	let native = 1_000_000;
	const active = { ...model, contextWindow: native };
	const models = { getModels: () => [{ ...model, contextWindow: native }] };
	const registry = { runtime: { models } };
	installContextCap(registry);
	assert.equal(refresh(active, registry).contextWindow, 350_000);
	writeFileSync(file, '{"base":350000,"overrides":{"fixture/new-registered-id":300000}}');
	assert.equal(refresh(active, registry).contextWindow, 300_000);
	native = 272_000;
	assert.equal(refresh(active, registry).contextWindow, 272_000);
	assert.equal(models.getModels()[0].contextWindow, 272_000);
});

test("context overrides are explicit and invalid policies fail", () => {
	assert.deepEqual(parseContextPolicy('{"base":350000,"overrides":{"fixture/new-registered-id":300000}}'), {
		base: 350000, claudeMultiplier: 1, overrides: { "fixture/new-registered-id": 300000 },
	});
	assert.throws(() => parseContextPolicy('{"base":350000,"overrides":{"fixture/new-registered-id":0}}'), /overrides/);
});
