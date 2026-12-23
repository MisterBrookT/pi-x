// @area models @speed commit
// brook 12-24 (roles-newest): a models.yaml entry may name a family, `phi-anthropic/opus:medium` = the newest Opus that is
// signed in and in scope. Exact ids still pin; /model roles shows the resolved id and a save keeps the family form.
import "../account/phi-host.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
delete process.env.PI_SUBAGENT_CHILD;
const home = process.env.PHI_HOME = mkdtempSync(join(tmpdir(), "phi-family-"));
const agent = process.env.PI_CODING_AGENT_DIR = mkdtempSync(join(tmpdir(), "phi-family-agent-"));
const { entryFor, pickForRole, resolveEntry, roleList } = await import("../../plugins/shared/role-models.ts");
const { config } = await import("../../plugins/account/chain.ts");
const { resolvePluginScope } = await import("../../plugins/shared/model-scope.ts");
const { RolesState } = await import("../../plugins/model-roles/state.ts");
const { RoleApplier } = await import("../../plugins/model-roles/apply.ts");
const { modelRolesHub } = await import("../../plugins/model-roles/hub.ts");

const ref = k => { const [provider, id] = k.split("/"); return { provider, id }; };
const OLD = ["phi-anthropic/claude-opus-5-5", "phi-anthropic/claude-opus-5-6", "phi-codex/gpt-6.2-sol", "phi-codex/gpt-6.3-astra", "antigravity-acp/gemini-4-neon"].map(ref);
const NEW = [...OLD, ref("phi-anthropic/claude-opus-5-10")];
const file = join(home, "models.yaml");
const YAML = "plain:\n  - phi-anthropic/opus:medium # newest\n  - phi-codex/sol:minimal\nworker:\n  - phi-anthropic/claude-opus-5-5:high\n  - antigravity-acp/neon:high\n";
mkdirSync(home, { recursive: true });
let n = 0;
const write = text => writeFileSync(file, `${text}# ${"x".repeat(++n)}\n`);

test("a family resolves to its newest version, compared as numbers; an exact id pins", () => {
	write(YAML);
	assert.deepEqual(pickForRole("plain", OLD), { provider: "phi-anthropic", id: "claude-opus-5-6", thinking: "medium" });
	assert.equal(pickForRole("plain", NEW).id, "claude-opus-5-10");
	assert.equal(pickForRole("worker", NEW).id, "claude-opus-5-5");
	assert.deepEqual(resolveEntry(ref("antigravity-acp/neon"), NEW), ref("antigravity-acp/gemini-4-neon"));
	assert.deepEqual(resolveEntry(ref("phi-anthropic/nosuch"), NEW), ref("phi-anthropic/nosuch"), "unknown stays as written");
	assert.equal(roleList("plain")[0].id, "opus", "the table keeps the family form");
});

test("Auto routes to the resolved model with the entry's effort", () => {
	write(YAML);
	const c = config(NEW, "plain");
	assert.deepEqual(c.chain, ["phi-anthropic/claude-opus-5-10", "phi-codex/gpt-6.2-sol"]);
	assert.deepEqual(c.skipped, []);
	assert.equal(entryFor(roleList("plain"), ref("phi-anthropic/claude-opus-5-10")).thinking, "medium");
});

test("enabledModels takes the same family form, so the new model stays in scope", async () => {
	const models = NEW.map(m => ({ ...m, name: m.id }));
	const { scopedModels } = await resolvePluginScope({ patterns: ["phi-anthropic/opus:medium", "phi-codex/gpt-6.3-astra:high"] }, { getAvailable: async () => models });
	assert.deepEqual(scopedModels.map(s => `${s.model.id}:${s.thinkingLevel}`), ["claude-opus-5-10:medium", "gpt-6.3-astra:high"]);
});

test("/model roles: the family is active as its resolved model, and an effort change keeps the family", () => {
	const infos = NEW.map(m => ({ ...m, signed: true, eligible: true }));
	const s = new RolesState({ plain: [{ ...ref("phi-anthropic/opus"), thinking: "medium" }, ref("phi-codex/sol")] }, ["plain"], infos);
	assert.equal(s.activeIndex(s.listOf("plain")), 0);
	assert.equal(s.resolve(s.listOf("plain")[0]).id, "claude-opus-5-10");
	s.act("enter"); s.act("enter");
	assert.equal(s.filtered()[s.cursor].id, "claude-opus-5-10", "the list opens on the resolved model");
	s.act("enter"); s.cursor = 3; s.act("enter");
	assert.deepEqual(s.draft[0], { provider: "phi-anthropic", id: "opus", thinking: "medium" });
	s.act("enter"); s.act({ type: "type", text: "opus-5-5" }); s.act("enter"); s.act("enter");
	assert.equal(s.draft[0].id, "claude-opus-5-5", "picking another version pins it");
});

test("page: the resolved id is sent beside the entry, and saving keeps the family", async () => {
	write(YAML);
	writeFileSync(join(home, "models-seen.json"), JSON.stringify({ models: NEW.map(m => ({ ...m, signed: true })) }));
	const route = (method, body) => modelRolesHub()({}).route(method, "/api/model-roles", async () => body);
	const { body } = await route("GET");
	assert.deepEqual(body.roles.plain[0], { provider: "phi-anthropic", id: "opus", thinking: "medium", signedIn: true });
	assert.equal(body.families["phi-anthropic/opus"], "claude-opus-5-10");
	const r = await route("POST", { role: "plain", list: [{ ...ref("phi-anthropic/opus"), thinking: "high" }] });
	assert.equal(r.status, 200);
	assert.match(readFileSync(file, "utf8"), /- phi-anthropic\/opus:high # newest/);
});

test("a session following its role moves to a newer version; a pinned pick stays", async () => {
	write(YAML);
	writeFileSync(join(agent, "settings.json"), "{}");
	for (const pinned of [false, true]) {
		const set = [], entries = pinned ? [{ type: "custom", customType: "phi-model-override", data: { on: true } }] : [];
		const a = new RoleApplier({ setModel: async m => { set.push(m.id); return true; }, setThinkingLevel() {}, appendEntry() {} });
		const ctx = { model: ref("phi-anthropic/claude-opus-5-6"), modelRegistry: { getAvailable: () => NEW, getAll: () => NEW, find: (provider, id) => NEW.find(m => m.provider === provider && m.id === id) }, sessionManager: { getLeafId: () => "x", getEntries: () => entries } };
		await a.repick(ctx, true);
		assert.deepEqual(set, [], "never on the return check alone");
		await a.repick(ctx, false);
		assert.deepEqual(set, pinned ? [] : ["claude-opus-5-10"]);
		if (!pinned) { ctx.model = ref("phi-anthropic/claude-opus-5-10"); assert.equal(await a.repick(ctx, false), undefined, "then it stays"); }
	}
});
