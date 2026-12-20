// @area models @speed commit
// brook 2026-12-20: "one model rule everywhere: every role is an ordered list; a session uses the first model that is signed
// in and not out of quota, and returns after reset." Auto is one list in models.yaml (`auto`), migrated once from
// settings.json enabledModels; a session's own /model pick still wins.
// brook 2026-12-21 (tools): "an explicit `pi --model phi-auto/auto` at start is a pin: today role plain (Opus) is applied
// over it, so the session lands on Opus."
// brook 2026-12-21 (tools): "per-entry effort for Auto: route() applies each auto entry's :thinking (neon:high ->
// fable:medium ...), else request.thinkingLevel; same for role lists, on the fall-through and on the return."
import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
delete process.env.PI_SUBAGENT_CHILD; delete process.env.PI_SUBAGENT_PARENT_SESSION; delete process.env.PHI_AGENT;
const home = process.env.PHI_HOME = mkdtempSync(join(tmpdir(), "phi-one-rule-"));
process.env.HOME = mkdtempSync(join(tmpdir(), "phi-one-rule-home-"));
const bin = join(home, "agy"); writeFileSync(bin, "#!/bin/sh\nexit 0\n"); chmodSync(bin, 0o700); process.env.PHI_AGY = bin;
const agent = process.env.PI_CODING_AGENT_DIR = mkdtempSync(join(tmpdir(), "phi-one-rule-agent-"));
const SETTINGS = join(agent, "settings.json"), YAML = join(home, "models.yaml");
const NEON = "antigravity-acp/gemini-4-neon", FABLE = "phi-anthropic/claude-fable-5-2", OPUS = "phi-anthropic/claude-opus-5-5", ASTRA = "phi-codex/gpt-6.3-astra";
writeFileSync(join(home, "config.json"), JSON.stringify({ accounts: [{ id: "own", label: "own" }, { id: "cx", label: "cx", provider: "codex", dir: home }] }));
writeFileSync(join(home, "auth.json"), "{}");
writeFileSync(SETTINGS, JSON.stringify({ theme: "x", enabledModels: ["phi-auto/auto", `${NEON}:high`, `${FABLE}:medium`, OPUS, ASTRA] }));
writeFileSync(YAML, `desk:\n  - ${NEON}:high\n  - ${FABLE}:medium\nplain:\n  - ${OPUS}\n`);
const { seed } = await import("../helpers/phi-state.mjs");
const { logClear } = await import("../../plugins/core/phidb.ts");
const { default: chain, config } = await import("../../plugins/account/chain.ts");
const { record, readEvents } = await import("../../plugins/account/route-log.ts");
const { pickForRole, setRole, roleList } = await import("../../plugins/shared/role-models.ts");
const { default: modelRoles } = await import("../../plugins/model-roles/index.ts");
const { default: registerAgents } = await import("../../plugins/agents/index.ts");
const { default: agentsConfig } = await import("../../agents.config.ts");
const { stopSingle } = await import("../../plugins/core/single-timer.ts");

const ref = k => { const [provider, id] = k.split("/"); return { provider, id, name: id }; };
const CATALOG = [NEON, FABLE, OPUS, ASTRA, "phi-auto/auto"].map(ref);
const key = m => `${m.provider}/${m.id}`;
const agyQuota = (left, at = Date.now()) => seed(home, "agy-usage", { checkedAt: at, left, fiveHourLeft: left });

/** The account plugin loaded (it installs the shared rule and migrates Auto's list at session start). */
const handlers = {};
let vm;
chain({ on: (n, f) => { handlers[n] = f; }, registerVirtualModel: v => { vm = v; }, events: { on() {}, emit() {} }, sendMessage() {} });

test("Auto is one list in models.yaml: migrated once from settings.json enabledModels; a save writes Pi's scope back", async () => {
	await handlers.session_start({ reason: "startup" }, { modelRegistry: { getAll: () => CATALOG, find: () => undefined }, ui: {}, sessionManager: { getSessionId: () => "s0" } });
	assert.deepEqual(roleList("auto").map(key), [NEON, FABLE, OPUS, ASTRA], "auto = enabledModels minus Auto itself");
	assert.deepEqual(roleList("auto").map(m => m.thinking), ["high", "medium", undefined, undefined], "the migration keeps :thinking");
	assert.match(readFileSync(YAML, "utf8"), /^auto:/m);
	// Routing reads the session's role list (no role = plain), not `auto` and not settings.json.
	assert.deepEqual(config(CATALOG).chain, [OPUS], "a session with no role routes over plain");
	assert.deepEqual(config(CATALOG, "desk").chain, [NEON, FABLE]);
	writeFileSync(SETTINGS, JSON.stringify({ theme: "x", enabledModels: [ASTRA] }));
	assert.deepEqual(config(CATALOG).chain, [OPUS], "settings.json enabledModels is not read for routing");
	setRole("auto", [ref(FABLE), { ...ref(NEON), thinking: "high" }]);
	assert.deepEqual(config(CATALOG).chain, [OPUS], "the auto list is not a routing source");
	const s = JSON.parse(readFileSync(SETTINGS, "utf8"));
	assert.deepEqual(s.enabledModels, ["phi-auto/auto", FABLE, `${NEON}:high`], "Pi's scope (Ctrl+P) is written from models.yaml auto");
	assert.equal(s.theme, "x", "other settings stay");
});

test("a role falls through on quota and comes back after the reset (the same rule as Auto)", () => {
	logClear("route-event", home); agyQuota(40);
	const signed = CATALOG;
	assert.equal(key(pickForRole("desk", signed)), NEON);
	const now = Date.now(), reset = now + 3600_000;
	record(home, NEON, "google-agy", { kind: "limit", scope: "account", reset }, now);
	assert.equal(readEvents(home).length, 1);
	assert.equal(key(pickForRole("desk", signed)), FABLE, "Neon out of quota: desk falls through to Fable");
	// After the reset a fresh agy reading with quota left brings Neon back.
	agyQuota(80, reset + 1000);
	const real = Date.now; Date.now = () => reset + 2000;
	try { assert.equal(key(pickForRole("desk", signed)), NEON, "back to Neon after its reset"); }
	finally { Date.now = real; }
});

test("Auto applies each entry's own effort: a fall-through changes it with the model, the return after reset restores it", t => {
	logClear("route-event", home); agyQuota(40);
	const plain = roleList("plain"); t.after(() => setRole("plain", plain));
	setRole("plain", [{ ...ref(NEON), thinking: "high" }, { ...ref(FABLE), thinking: "medium" }, ref(OPUS)]);
	const ctx = { modelRegistry: { getAll: () => CATALOG, find: (p, id) => CATALOG.find(m => m.provider === p && m.id === id) }, sessionManager: { getSessionId: () => "a1" } };
	const route = () => { const r = vm.route({ thinkingLevel: "low" }, ctx); return `${key(r.model)}:${r.thinkingLevel}`; };
	assert.equal(route(), `${NEON}:high`);
	const now = Date.now(), reset = now + 3600_000;
	record(home, NEON, "google-agy", { kind: "limit", scope: "account", reset }, now);
	assert.equal(route(), `${FABLE}:medium`, "fall-through: Fable at its own effort");
	record(home, FABLE, "own", { kind: "limit", scope: "model", reset }, now);
	assert.equal(route(), `${OPUS}:low`, "an entry with no :thinking keeps the session's level");
	agyQuota(80, reset + 1000);
	const real = Date.now; Date.now = () => reset + 2000;
	try { assert.equal(route(), `${NEON}:high`, "back to Neon at high after its reset"); } finally { Date.now = real; }
});

function roleSession(role, { model, entries = [] } = {}) {
	const h = new Map(), notes = [];
	const s = { model: model ?? ref(NEON), thinking: "high", idle: true };
	if (role) entries.push({ type: "custom", customType: "phi-agent", data: { role } });
	const pi = {
		on: (n, f) => h.set(n, f), events: { on() {}, emit() {} },
		setModel: async m => { s.model = m; await h.get("model_select")?.({ model: m, source: "set" }); return true; },
		setThinkingLevel: l => { s.thinking = l; },
		appendEntry: (customType, data) => entries.push({ type: "custom", customType, data }),
		getSettings: () => ({}),
	};
	const ctx = { mode: "tui", cwd: "/", get model() { return s.model; }, isIdle: () => s.idle,
		modelRegistry: { getAll: () => CATALOG, getAvailable: () => CATALOG, find: (p, id) => CATALOG.find(m => m.provider === p && m.id === id) },
		sessionManager: { getEntries: () => entries, getLeafId: () => entries.length, getSessionId: () => "r1" }, ui: { notify: (m, l) => notes.push({ m, l }) } };
	const api = modelRoles(pi, { tickMs: 3_600_000 }); stopSingle("model-roles-apply");
	const fire = (n, e = {}) => h.get(n)?.(e, ctx);
	return { s, ctx, pi, api, fire, entries };
}

test("Auto and a role skip empty Claude for Astra and return on fresh quota", async t => {
	logClear("route-event", home);
	const desk = roleList("desk");
	t.after(() => { setRole("desk", desk); seed(home, "accounts-usage.json", {}); });
	setRole("desk", [ref(FABLE), ref(ASTRA)]);
	const r = roleSession("desk", { model: ref(FABLE) });
	await r.fire("session_start", { reason: "startup" });
	for (const [left, expected] of [[0, ASTRA], [21, FABLE]]) {
		seed(home, "accounts-usage.json", { own: { left, checkedAt: Date.now() } });
		await r.fire("before_agent_start");
		assert.equal(key(r.s.model), expected);
		assert.equal(key(vm.route({}, r.ctx).model), expected);
	}
});

test("Escape during Pi retry sleep leaves an omitted error: the role must not edit or continue again", async () => {
	logClear("route-event", home); agyQuota(40);
	const r = roleSession("desk");
	await r.fire("session_start", { reason: "startup" });
	await r.fire("before_agent_start");
	record(home, NEON, "google-agy", { kind: "limit", scope: "account", reset: Date.now() + 3600_000 });
	await r.fire("turn_end", { message: { role: "assistant", stopReason: "error" }, messageEntryId: "failed" });
	const context = { contextEntries: [{ sourceEntry: { id: "failed" }, messages: [] }] };
	assert.equal(await r.fire("agent_before_settle", { outcome: "error", context }), undefined);
	assert.equal(key(r.s.model), NEON);
});

test("a role session on a model that hits its limit re-picks at the turn boundary, drops the failed request, continues; returns after reset", async () => {
	logClear("route-event", home); agyQuota(40);
	const r = roleSession("desk");
	r.s.thinking = "high";
	await r.fire("session_start", { reason: "startup" });
	await r.fire("before_agent_start");
	const now = Date.now(), reset = now + 3600_000;
	record(home, NEON, "google-agy", { kind: "limit", scope: "account", reset }, now);
	await r.fire("turn_end", { message: { role: "assistant", stopReason: "error", errorMessage: "quota exceeded" }, messageEntryId: "e1" });
	const out = await r.fire("agent_before_settle", { outcome: "error" });
	assert.equal(out?.continue, true);
	assert.deepEqual(out.entries[0], { type: "context_edit", targetId: "e1", replacement: null });
	assert.equal(key(r.s.model), FABLE); assert.equal(r.s.thinking, "medium");
	await r.fire("agent_end");
	assert.equal(key(r.s.model), FABLE, "still Fable before the reset");
	agyQuota(80, reset + 1000);
	const real = Date.now; Date.now = () => reset + 2000;
	try { await r.fire("agent_end"); } finally { Date.now = real; }
	assert.equal(key(r.s.model), NEON, "back to Neon at the turn boundary after its reset");
	assert.equal(r.s.thinking, "high", "and back to Neon's own effort");
});

// brook 12-21 (tools live check): a desk session on Neon with a Neon limit already on record (another session hit it) kept
// sending to Neon; it must move before the request, costing no failed request of its own.
test("a limit already on record moves a role session at the turn start, before any request", async () => {
	logClear("route-event", home); agyQuota(40);
	const r = roleSession("desk");
	await r.fire("session_start", { reason: "startup" });
	record(home, NEON, "google-agy", { kind: "limit", scope: "account", reset: Date.now() + 3600_000 });
	await r.fire("before_agent_start");
	assert.equal(key(r.s.model), FABLE); assert.equal(r.s.thinking, "medium");
});

test("a session's own /model pick stays while its model works; with no usable account it falls back once and keeps the pin", async () => {
	logClear("route-event", home); agyQuota(40);
	const r = roleSession("desk");
	await r.fire("session_start", { reason: "startup" });
	await r.pi.setModel(ref(NEON)); // by hand
	await r.fire("turn_end", { message: { role: "assistant", stopReason: "error" }, messageEntryId: "e0" });
	assert.equal(await r.fire("agent_before_settle", { outcome: "error" }), undefined, "an error on a working pin moves nothing");
	assert.equal(key(r.s.model), NEON);
	record(home, NEON, "google-agy", { kind: "limit", scope: "account", reset: Date.now() + 3600_000 });
	await r.fire("turn_end", { message: { role: "assistant", stopReason: "error" }, messageEntryId: "e1" });
	const out = await r.fire("agent_before_settle", { outcome: "error" });
	assert.equal(out?.continue, true);
	assert.deepEqual(out.entries[0], { type: "context_edit", targetId: "e1", replacement: null });
	assert.equal(out.entries[1].content, `Role fallback: ${FABLE} (no usable account)`, "one line, said as it is");
	assert.equal(key(r.s.model), FABLE);
	assert.equal(r.api.applier.overridden(r.ctx), true, "the pin is kept for the return");
});

test("`pi --model phi-auto/auto` at launch is a pin: role plain is not applied over it", async () => {
	logClear("route-event", home);
	const argv = process.argv;
	process.argv = [...argv, "--model", "phi-auto/auto"];
	try {
		const AUTO = ref("phi-auto/auto"), all = [...CATALOG];
		const s = { model: AUTO, tools: ["read"] }, entries = [];
		const h = new Map();
		const pi = { on: (n, f) => h.set(n, f), registerCommand() {}, registerTool() {}, getActiveTools: () => s.tools, setActiveTools() {},
			setModel: async m => { s.model = m; return true; }, setThinkingLevel() {}, appendEntry: (customType, data) => entries.push({ type: "custom", customType, data }), getSessionName: () => "x" };
		registerAgents(pi, async () => agentsConfig, { hub: async () => { throw new Error("no hub"); }, on: () => false });
		const ctx = { get model() { return s.model; }, modelRegistry: { getAll: () => all, getAvailable: () => all, find: (p, id) => all.find(m => m.provider === p && m.id === id) },
			sessionManager: { getEntries: () => entries }, ui: { notify() {} } };
		await h.get("session_start")({ reason: "startup" }, ctx);
		assert.equal(key(s.model), "phi-auto/auto", "the launch --model stays");
		const r = roleSession(undefined, { model: AUTO });
		await r.fire("session_start", { reason: "startup" });
		assert.equal(r.api.applier.overridden(r.ctx), true, "model-roles treats it as the session's own pick");
	} finally { process.argv = argv; }
});
