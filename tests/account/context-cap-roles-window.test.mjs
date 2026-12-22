// @area models @speed commit
// brook 12-19 (via desk/tools): "Gemini Neon (antigravity-acp/gemini-4-neon, real window 786432) must cap at 400k like the
// other models." Every physical model is capped, independent of enabledModels or models.yaml scope: getModel (singular) is
// capped too, a late provider is capped, models.yaml edits or removal never change the cap, and a context-limit.json
// edit (hot policy) applies on the next lookup.
import "./phi-host.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const agent = process.env.PI_CODING_AGENT_DIR = mkdtempSync(join(tmpdir(), "phi-cap-agent-"));
const home = process.env.PHI_HOME = mkdtempSync(join(tmpdir(), "phi-cap-home-"));
writeFileSync(join(agent, "context-limit.json"), JSON.stringify({ base: 400000 }));
writeFileSync(join(agent, "settings.json"), JSON.stringify({ enabledModels: ["phi-anthropic/claude-opus-5-5"] }));
const yamlFile = join(home, "models.yaml");
writeFileSync(yamlFile, "worker:\n  - antigravity-acp/gemini-4-neon:high\n");
const { installContextCap } = await import("../../plugins/account/context-cap.ts");

const NEON = { provider: "antigravity-acp", id: "gemini-4-neon", contextWindow: 786432 };
function catalog(list) {
	const models = {
		list,
		getModels() { return this.list.map(m => ({ ...m })); },
		getAllModels() { return this.getModels(); },
		getModel(p, id) { const m = this.list.find(x => x.provider === p && x.id === id); return m && { ...m }; },
	};
	return { runtime: { models }, getAll: () => models.getAllModels() };
}
const neonOf = (r) => r.runtime.models.getModels().find(m => m.id === "gemini-4-neon").contextWindow;
let tick = Date.now() / 1000;
const touch = (f, text) => { writeFileSync(f, text); tick += 10; utimesSync(f, tick, tick); };

test("every physical model is capped: Neon via getModels, getAllModels and getModel", () => {
	const r = catalog([NEON]);
	assert.equal(installContextCap(r), true);
	assert.equal(neonOf(r), 400000);
	assert.equal(r.runtime.models.getAllModels()[0].contextWindow, 400000);
	assert.equal(r.runtime.models.getModel("antigravity-acp", "gemini-4-neon").contextWindow, 400000);
});

test("a provider registered after install is capped", () => {
	const r = catalog([]);
	installContextCap(r);
	r.runtime.models.list.push({ ...NEON });
	assert.equal(r.runtime.models.getModel("antigravity-acp", "gemini-4-neon").contextWindow, 400000);
	assert.equal(neonOf(r), 400000);
});

test("models.yaml edits or removal do not change the cap: it is independent of scope", () => {
	const r = catalog([NEON]);
	installContextCap(r);
	touch(yamlFile, "worker:\n  - phi-codex/gpt-6.2-sol\n");
	assert.equal(neonOf(r), 400000);
	touch(yamlFile, "worker:\n  - antigravity-acp/gemini-4-neon\n");
	assert.equal(neonOf(r), 400000);
	rmSync(yamlFile);
	assert.equal(neonOf(r), 400000);
	assert.equal(r.runtime.models.getModel("antigravity-acp", "gemini-4-neon").contextWindow, 400000);
});

test("hot policy: context-limit.json edits and per-model overrides apply on the next lookup", () => {
	const limitFile = join(agent, "context-limit.json");
	const r = catalog([NEON, { provider: "p", id: "small", contextWindow: 300000 }]);
	installContextCap(r);
	try {
		touch(limitFile, JSON.stringify({ base: 500000 }));
		assert.equal(neonOf(r), 500000);
		assert.equal(r.runtime.models.getModel("p", "small").contextWindow, 300000);
		touch(limitFile, JSON.stringify({ base: 500000, overrides: { "antigravity-acp/gemini-4-neon": 250000 } }));
		assert.equal(neonOf(r), 250000);
		touch(limitFile, JSON.stringify({ base: 100000 }));
		assert.equal(neonOf(r), 100000);
		assert.equal(r.runtime.models.getModel("p", "small").contextWindow, 100000);
	} finally { touch(limitFile, JSON.stringify({ base: 400000 })); }
});
