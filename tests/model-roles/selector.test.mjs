// @area agents @speed commit
// brook 12-19 (/model roles tab, via desk): "Pi's /model gets a third scope: `Scope: all | scoped | roles` (Tab cycles).
// all / scoped: unchanged. roles: list desk, meta, plain, worker, scout, each showing its ordered models with effort. Enter
// on a role -> the model list -> pick a model -> pick effort. Unsigned providers dimmed; picking one opens /login. In roles
// scope Ctrl+S = save to that role."
import test from "node:test";
import assert from "node:assert/strict";
import { initTheme, ModelSelectorComponent } from "@earendil-works/pi-coding-agent";
import { KeybindingsManager, setKeybindings } from "@earendil-works/pi-tui";
import { KEYBINDINGS } from "../../node_modules/@earendil-works/pi-coding-agent/dist/core/keybindings.js";
import { RolesState } from "../../plugins/model-roles/state.ts";
import { RolesModelSelector } from "../../plugins/model-roles/selector.ts";

initTheme();
setKeybindings(new KeybindingsManager(KEYBINDINGS)); // as Pi's interactive mode does (app.* keys)
const strip = (s) => s.replace(/\x1b\[[0-9;]*m/g, "");
const M = (provider, id, signed = true) => ({ provider, id, name: id, signed });
const MODELS = [M("phi-anthropic", "claude-opus-5-5"), M("phi-codex", "gpt-6.3-astra"), M("antigravity-acp", "gemini-4-neon", false)];
const TABLE = { desk: [{ provider: "phi-anthropic", id: "claude-opus-5-5", thinking: "medium" }], worker: [{ provider: "antigravity-acp", id: "gemini-4-neon", thinking: "low" }, { provider: "phi-codex", id: "gpt-6.3-astra", thinking: "low" }] };
const ROLES = ["desk", "meta", "plain", "worker", "scout"];
const DEFAULTS = (r) => (r === "scout" ? [{ provider: "phi-anthropic", id: "claude-opus-5-5" }] : undefined);
const state = () => new RolesState(structuredClone(TABLE), ROLES, MODELS, DEFAULTS);

test("pin: Pi's ModelSelectorComponent still has the private bits the roles tab relies on", () => {
	const src = ModelSelectorComponent.toString();
	for (const bit of ["scope = \"all\"", "scopeText", "scopeHintText", "scopedModelItems", "setScope(", "handleInput(keyData)", "\"tui.input.tab\"", "\"app.models.save\"", "\"tui.select.confirm\""])
		assert.ok(src.includes(bit), `Pi's ModelSelectorComponent lost ${bit}: plugins/model-roles/selector.ts must follow`);
	assert.equal(ModelSelectorComponent.length >= 0, true);
});

test("state: Enter into a role, change an entry to a model with its own effort, save; the active entry is the first signed-in", () => {
	const s = state();
	s.cursor = 3; s.act("enter");
	assert.equal(s.level, "role"); assert.equal(s.role, "worker");
	assert.equal(s.activeIndex(s.draft), 1, "gemini is not signed in, so the codex fallback is active");
	s.act("enter"); assert.equal(s.level, "models");
	s.act({ type: "type", text: "opus" }); assert.deepEqual(s.filtered().map(m => m.id), ["claude-opus-5-5"]);
	s.act("enter"); assert.equal(s.level, "effort");
	s.cursor = 4; s.act("enter");
	assert.deepEqual(s.draft[0], { provider: "phi-anthropic", id: "claude-opus-5-5", thinking: "high" });
	assert.equal(s.draft[1].thinking, "low", "the fallback keeps its own effort");
	assert.deepEqual(s.act("save"), { type: "save", role: "worker", list: s.table.worker });
});

test("state: add a fallback, reorder, remove, auto; an unsigned model offers sign-in; Esc goes back a level", () => {
	const s = state();
	s.act("enter"); // desk
	s.cursor = 1; s.act("enter"); s.act({ type: "type", text: "astra" }); s.act("enter"); s.cursor = 2; s.act("enter");
	assert.deepEqual(s.draft.map(m => `${m.id}:${m.thinking}`), ["claude-opus-5-5:medium", "gpt-6.3-astra:low"]);
	s.act("moveUp"); assert.equal(s.draft[0].id, "gpt-6.3-astra");
	s.act("remove"); assert.deepEqual(s.draft.map(m => m.id), ["claude-opus-5-5"]);
	s.cursor = s.roleRows().length - 1; s.act("enter"); assert.equal(s.draft, null, "auto");
	assert.deepEqual(s.act("save"), { type: "save", role: "desk", list: null });
	assert.equal(s.listOf("desk"), undefined);
	s.cursor = 0; s.act("enter"); s.act({ type: "type", text: "neon" }); s.act("enter");
	assert.equal(s.level, "signin");
	assert.deepEqual(s.act("enter"), { type: "signin", provider: "antigravity-acp" });
	s.act("back"); assert.equal(s.level, "models"); s.act("back"); assert.equal(s.level, "role"); s.act("back"); assert.equal(s.level, "roles");
	assert.deepEqual(s.act("back"), { type: "exit" });
});

function selector({ scoped = [], saved = [] } = {}) {
	const tui = { requestRender() {} };
	const avail = MODELS.filter(m => m.signed).map(m => ({ ...m, api: "x", reasoning: true }));
	const runtime = { getAvailableSnapshot: () => avail, getModel: (p, id) => avail.find(m => m.provider === p && m.id === id), refresh: () => new Promise(() => {}), getError: () => undefined };
	const events = [];
	const paint = { fg: (_c, t) => t, bold: (t) => t };
	const st = state();
	const c = new RolesModelSelector({ state: st, paint, save: (role, list) => { saved.push({ role, list }); }, signIn: (p) => events.push(`signin ${p}`) },
		tui, avail[0], runtime, scoped, (m) => events.push(`select ${m.id}`), () => events.push("cancel"), undefined, (m) => events.push(`default ${m.id}`), undefined);
	return { c, st, events, saved, screen: () => strip(c.render(100).join("\n")) };
}

test("keystrokes: Tab reaches roles (scoped skipped when none), Enter goes into a role, Ctrl+S saves it, Esc comes back, Tab returns to Pi's list", () => {
	const s = selector();
	assert.match(s.screen(), /Scope: all \| roles/);
	assert.match(s.screen(), /claude-opus-5-5/, "Pi's own list in all");
	s.c.handleInput("\t");
	assert.ok(s.c.rolesScope);
	assert.match(s.screen(), /desk\s+phi-anthropic\/claude-opus-5-5:medium/);
	assert.match(s.screen(), /worker\s+antigravity-acp\/gemini-4-neon:low \(not signed in\) > phi-codex\/gpt-6.3-astra:low/);
	assert.match(s.screen(), /meta\s+\(none\)\s+\(auto\)/);
	for (let i = 0; i < 3; i++) s.c.handleInput("\x1b[B");
	s.c.handleInput("\r");
	assert.match(s.screen(), /worker/); assert.match(s.screen(), /✓ active/); assert.match(s.screen(), /\+ add a fallback/);
	s.c.handleInput("\x1b[1;3A"); // alt+up on the first row: nothing
	s.c.handleInput("\x1b[B"); s.c.handleInput("\x1b[1;3A"); // move codex to the top
	s.c.handleInput("\x13"); // ctrl+s
	assert.deepEqual(s.saved.map(x => x.list.map(m => m.id)), [["gpt-6.3-astra", "gemini-4-neon"]]);
	assert.match(s.screen(), /Saved worker/);
	s.c.handleInput("\x1b"); assert.equal(s.st.level, "roles");
	s.c.handleInput("\t"); assert.ok(!s.c.rolesScope); assert.match(s.screen(), /Scope: all \| roles/);
	s.c.handleInput("\r"); assert.deepEqual(s.events, ["select claude-opus-5-5"], "Enter in all = Pi's this-session select");
});

test("keystrokes: with scoped models Tab cycles all -> scoped -> roles -> all; Ctrl+S in scoped is Pi's default", () => {
	const avail = { provider: "phi-codex", id: "gpt-6.3-astra", api: "x" };
	const s = selector({ scoped: [{ model: avail }] });
	assert.match(s.screen(), /Scope: all \| scoped \| roles/);
	s.c.handleInput("\t"); assert.ok(s.c.rolesScope, "scoped -> roles");
	s.c.handleInput("\t"); assert.match(s.screen(), /all/); assert.ok(!s.c.rolesScope);
	s.c.handleInput("\t"); s.c.handleInput("\x13");
	assert.deepEqual(s.events, ["default gpt-6.3-astra"]);
});

// brook 12-19 (via tools, page-1920.png showed worker with gemini-4-neon:low and :medium): "one row per model in a role;
// effort is set on that row."
test("state: a model already in the role is marked in list; picking it edits that row's effort, no second row", () => {
	const s = state();
	s.cursor = 3; s.act("enter"); // worker: gemini:low, astra:low
	s.cursor = 2; s.act("enter"); // + add a fallback
	assert.equal(s.inList(MODELS[1]), 1, "astra is row 2");
	assert.equal(s.inList(MODELS[0]), -1, "opus is not in worker");
	s.act({ type: "type", text: "astra" }); s.act("enter");
	assert.equal(s.level, "effort"); assert.equal(s.target, 1); assert.equal(s.cursor, 2, "starts at the row's own effort (low)");
	s.cursor = 4; s.act("enter");
	assert.deepEqual(s.draft.map(m => `${m.id}:${m.thinking}`), ["gemini-4-neon:low", "gpt-6.3-astra:high"]);
	assert.equal(s.level, "role"); assert.equal(s.cursor, 1);
	// change row 1 (gemini) to astra: goes to astra's row; the row being changed is not "in list" itself.
	s.cursor = 0; s.act("enter");
	assert.equal(s.inList(MODELS[2]), -1, "the row being changed is not marked");
	s.act({ type: "type", text: "astra" }); s.act("enter");
	assert.equal(s.target, 1); s.act("enter");
	assert.equal(s.draft.length, 2, "still one row per model");
});

test("render: the model list marks a model already in the role `in list`", () => {
	const s = selector();
	s.c.handleInput("\t");
	for (let i = 0; i < 3; i++) s.c.handleInput("\x1b[B");
	s.c.handleInput("\r"); // worker
	s.c.handleInput("\x1b[B"); s.c.handleInput("\x1b[B"); s.c.handleInput("\r"); // + add a fallback
	assert.equal(s.st.level, "models");
	assert.match(s.screen(), /gpt-6.3-astra \[phi-codex\] in list/);
	assert.doesNotMatch(s.screen(), /claude-opus-5-5 \[phi-anthropic\] in list/);
});
