// @area models @speed pr
// brook 2026-12-25 (provider rename): "old sessions, settings, models.yaml keep the name they were written with; every read maps
// both". pi-anthropic resolves but is not in Pi's available list, so a read that compares names finds nothing. Made-up data.
import "../account/phi-host.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
delete process.env.PI_SUBAGENT_CHILD;
const home = process.env.PHI_HOME = mkdtempSync(join(tmpdir(), "provider-names-")), agent = process.env.PI_CODING_AGENT_DIR = mkdtempSync(join(tmpdir(), "provider-names-agent-"));
const ID = "claude-opus-5-5", OLD = { provider: "phi-anthropic", id: ID }, NEW = { provider: "pi-anthropic", id: ID }, SOL = { provider: "phi-codex", id: "gpt-6.2-sol" };
const YAML = `plain:\n  - pi-anthropic/opus:high\n  - phi-codex/gpt-6.2-sol\n`;
writeFileSync(join(home, "models.yaml"), YAML);
writeFileSync(join(agent, "context-limit.json"), JSON.stringify({ base: 300000, overrides: { [`phi-anthropic/${ID}`]: 200000, "pi-codex/gpt-6.2-sol": 100000 } }));
const { config: autoConfig } = await import("../../plugins/account/chain.ts");
const { contextLimit } = await import("../../plugins/account/context-cap.ts");
const { config } = await import("../../plugins/phi-anthropic/config.ts");
const { resolvePluginScope } = await import("../../plugins/shared/model-scope.ts");
const { setRole, readRoleModels } = await import("../../plugins/shared/role-models.ts");
const { childModel } = await import("../../plugins/subagents/simple-subagent.ts");
const { RoleApplier } = await import("../../plugins/model-roles/apply.ts");
const { RolesState } = await import("../../plugins/model-roles/state.ts");
const { modelRolesBody, saveRole, seenFile } = await import("../../plugins/model-roles/seen.ts");
const { writeSeen } = await import("../../plugins/model-roles/index.ts");

test("Auto routes a models.yaml entry under either name, once", () => {
	assert.deepEqual(autoConfig([OLD, SOL]).models.map(m => m.model), [`phi-anthropic/${ID}`, "phi-codex/gpt-6.2-sol"]);
	assert.deepEqual(autoConfig([OLD, SOL]).skipped, []);
});

test("a context limit set for one name holds for the other", () => {
	assert.equal(contextLimit(OLD), 200000); assert.equal(contextLimit(NEW), 200000);
	assert.equal(contextLimit(SOL), 100000);
});

test("fast mode names both, for a phi that reads fastProviders by the exact name", () => {
	assert.deepEqual(config.fastProviders, { "phi-anthropic": "anthropic", "pi-anthropic": "anthropic" });
});

test("a fast-mode refusal noted under either name (phi writes the name as it is) counts for both", async () => {
	const { kvSet } = await import("../../plugins/shared/phidb.ts"), { fastModeFellBack } = await import("../../plugins/shared/fast-mode.ts");
	kvSet("fast-fallbacks", [`pi-anthropic/${ID}`]);
	for (const m of [OLD, NEW]) assert.ok(fastModeFellBack(m), m.provider);
});

test("enabledModels under pi-anthropic is not an empty scope", async () => {
	const full = [OLD, SOL].map(m => ({ ...m, name: m.id })), rt = { getAvailable: async () => full, getAvailableSnapshot: () => full, getModels: () => full };
	for (const p of [`pi-anthropic/${ID}`, "pi-anthropic/opus:high", "pi-anthropic/*"]) assert.deepEqual((await resolvePluginScope({ patterns: [p] }, rt)).scopedModels.map(m => m.model.provider), ["phi-anthropic"], p);
});

test("a subagent gets the name pi-subagents finds in the available list", () => {
	const parent = { model: NEW, thinking: "low", available: [OLD, SOL] };
	for (const asked of [undefined, ID, `pi-anthropic/${ID}`, `phi-anthropic/${ID}`]) assert.equal(childModel(asked, parent), `phi-anthropic/${ID}:low`, String(asked));
	assert.equal(childModel(undefined, { ...parent, model: SOL }, "plain"), `phi-anthropic/${ID}:high`, "a role entry");
});

test("a session on the other name of its role's model is not switched", async () => {
	const set = [], pi = { setModel: async m => { set.push(m); return true; }, setThinkingLevel() {}, appendEntry() {} };
	const reg = { getAvailable: () => [OLD, SOL], getAll: () => [OLD, NEW, SOL], find: (provider, id) => ({ provider, id }) };
	const ctx = model => ({ model, scopedModels: [], modelRegistry: reg, sessionManager: { getEntries: () => [], getLeafId: () => "l" } });
	for (const m of [OLD, NEW]) assert.equal(await new RoleApplier(pi).repick(ctx(m), false), undefined, m.provider);
	assert.deepEqual(set, []);
	assert.match(await new RoleApplier(pi).repick(ctx(SOL), false), /claude-opus-5-5/, "another model still moves");
});

test("/model and the page: each model once, an entry of either name is signed in, its row is found and saved", async () => {
	const ctx = { sessionManager: { getSessionId: () => "s1" }, scopedModels: [], modelRegistry: { getAvailable: () => [OLD, SOL], getAll: () => [OLD, SOL, NEW, { provider: "pi-auto", id: "auto" }] } };
	await writeSeen(ctx);
	const { models } = JSON.parse(readFileSync(seenFile("s1"), "utf8"));
	assert.deepEqual(models.map(m => m.provider), ["phi-anthropic", "phi-codex", "pi-auto"], "Auto under the session's only name stays");
	assert.deepEqual((await modelRolesBody("s1")).roles.plain.map(r => r.signedIn), [true, true]);
	const st = new RolesState(readRoleModels().table, ["plain"], models);
	st.act("enter"); assert.ok(st.signed(st.draft[0])); assert.equal(st.activeIndex(st.draft), 0);
	st.editing = 1; assert.equal(st.inList(models[0]), 0);
	assert.equal((await saveRole({ role: "worker", list: [NEW] }, "s1")).error, undefined);
	assert.throws(() => setRole("scout", [OLD, NEW]), /already in scout/);
	assert.ok(readFileSync(join(home, "models.yaml"), "utf8").startsWith(YAML), "what was written stays as written");
});
