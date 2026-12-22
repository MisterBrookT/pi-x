// @area agents @speed commit
// brook 12-19 (/model roles tab, via desk): "Apply: on save, running sessions of that role switch in place (pi.setModel +
// thinking): idle now, busy at turn end. Same conversation, no restart. A session's own /model or Ctrl+P pick wins over its
// role until cleared ('follow role' option in this-session scope)." And: "/model" goes to ours, not Pi's.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import modelRoles, { OPEN_EVENT } from "../../plugins/model-roles/index.ts";
import { modelCommand, openModelSelector } from "../../plugins/editor/index.ts";
import { DEFAULT_MODELS_YAML, fallbackForPinned, setModelUsable, setRole } from "../../plugins/shared/role-models.ts";
import { stopInterval } from "../../plugins/shared/timers.ts";

const MODELS = [{ provider: "phi-anthropic", id: "claude-opus-5-5" }, { provider: "phi-codex", id: "gpt-6.3-astra" }, { provider: "phi-codex", id: "gpt-6.2-sol" }, { provider: "antigravity-acp", id: "gemini-4-neon" }];

function session(role, { idle = true } = {}) {
	const handlers = new Map(), bus = new Map(), notes = [], entries = role ? [{ type: "custom", customType: "phi-agent", data: { role } }] : [];
	const s = { model: MODELS[0], thinking: "medium", idle };
	const pi = {
		on: (n, h) => handlers.set(n, h),
		events: { on: (c, h) => bus.set(c, h), emit: (c, d) => bus.get(c)?.(d) },
		setModel: async (m) => { const prev = s.model; s.model = m; await handlers.get("model_select")?.({ model: m, previousModel: prev, source: "set" }); return true; },
		setThinkingLevel: (l) => { s.thinking = l; },
		appendEntry: (customType, data) => entries.push({ type: "custom", customType, data }),
		getSettings: () => ({}),
	};
	const ctx = {
		mode: "tui", cwd: "/",
		get model() { return s.model; },
		isIdle: () => s.idle,
		modelRegistry: { getAll: () => MODELS, getAvailable: () => MODELS, find: (p, id) => MODELS.find(m => m.provider === p && m.id === id) },
		sessionManager: { getEntries: () => entries, getLeafId: () => entries.length },
		ui: { notify: (m, l) => notes.push({ m, l }) },
	};
	let setCount = 0;
	const originalSetModel = pi.setModel;
	pi.setModel = async (m) => { setCount++; return originalSetModel(m); };
	const api = modelRoles(pi, { tickMs: 3_600_000 });
	stopInterval("model-roles-apply");
	const fire = (n, e = {}) => handlers.get(n)?.(e, ctx);
	return { s, ctx, pi, api, notes, entries, fire, tick: () => api.applier.check(ctx), pick: (m) => pi.setModel(m), setCount: () => setCount };
}

const fresh = () => { mkdirSync(process.env.PHI_HOME, { recursive: true }); writeFileSync(join(process.env.PHI_HOME, "models.yaml"), DEFAULT_MODELS_YAML); };
const gemini = [{ provider: "antigravity-acp", id: "gemini-4-neon", thinking: "high" }, { provider: "phi-anthropic", id: "claude-opus-5-5", thinking: "medium" }];

test("a pinned model falls back only while unavailable, then returns", async () => {
	fresh();
	setRole("plain", [{ provider: "phi-anthropic", id: "claude-opus-5-5" }, { provider: "phi-codex", id: "gpt-6.2-sol" }]);
	setModelUsable(m => m.provider !== "phi-anthropic");
	assert.equal(fallbackForPinned("plain", MODELS[0], MODELS)?.id, "gpt-6.2-sol");
	setModelUsable(() => true);
	assert.equal(fallbackForPinned("plain", MODELS[0], MODELS), undefined);
	const p = session("plain"); await p.fire("session_start"); const before = p.s.model, calls = p.setCount();
	await p.fire("before_agent_start");
	assert.equal(p.s.model, before, "a working pinned model is not changed");
	assert.equal(p.setCount(), calls, "a working pinned model does not call setModel");
	setModelUsable(m => m.provider !== "phi-anthropic");
	const pinned = session("plain"); await pinned.fire("session_start"); await pinned.pick(MODELS[0]);
	const first = await pinned.api.applier.repick(pinned.ctx, false, true);
	const second = await pinned.api.applier.repick(pinned.ctx, false, true);
	assert.match(first, /^Role fallback:/); assert.equal(second, undefined, "one notice per outage");
	setModelUsable(undefined);
});

test("a save switches an idle worker now, once per stamp; other roles are ignored", async () => {
	fresh();
	const w = session("worker"), d = session("desk"), plain = session(undefined);
	for (const x of [w, d, plain]) await x.fire("session_start");
	setRole("worker", gemini);
	await w.tick(); await d.tick(); await plain.tick();
	assert.equal(w.s.model.id, "gemini-4-neon"); assert.equal(w.s.thinking, "high");
	assert.equal(d.s.model.id, "claude-opus-5-5", "desk ignores a worker save"); assert.equal(plain.s.model.id, "claude-opus-5-5");
	w.s.model = MODELS[1]; await w.tick();
	assert.equal(w.s.model.id, "gpt-6.3-astra", "applied once per stamp");
	setRole("plain", [{ provider: "phi-codex", id: "gpt-6.3-astra", thinking: "low" }]);
	await plain.tick(); assert.equal(plain.s.model.id, "gpt-6.3-astra", "plain pi = role plain");
});

test("a busy session waits for its turn end; an overridden session is skipped until follow role", async () => {
	fresh();
	const w = session("worker", { idle: false }), o = session("worker");
	await w.fire("session_start"); await o.fire("session_start");
	await o.pick(MODELS[1]); // the session's own /model pick
	setRole("worker", gemini);
	await w.tick(); assert.equal(w.s.model.id, "claude-opus-5-5", "busy: not yet");
	await w.api.applier.check(w.ctx, true); assert.equal(w.s.model.id, "gemini-4-neon", "applied at turn end");
	assert.equal(w.api.applier.overridden(w.ctx), false, "a role apply is not an override");
	await o.tick(); assert.equal(o.s.model.id, "gpt-6.3-astra", "own pick wins");
	assert.deepEqual(o.entries.at(-1), { type: "custom", customType: "phi-model-override", data: { on: true } });
	await o.api.applier.follow(o.ctx);
	assert.equal(o.s.model.id, "gemini-4-neon"); assert.equal(o.api.applier.overridden(), false);
	setRole("worker", [{ provider: "phi-codex", id: "gpt-6.3-astra", thinking: "xhigh" }]);
	await o.tick(); assert.equal(o.s.thinking, "xhigh", "follows the role again");
});

test("the editor sends /model, /model <term> and Ctrl+L to ours; other text and no listener stay Pi's", () => {
	assert.equal(modelCommand("/model"), null); assert.equal(modelCommand("/model opus"), "opus");
	assert.equal(modelCommand("/models"), undefined); assert.equal(modelCommand("hi /model"), undefined);
	const seen = [], bus = new Map(), pi = { events: { on: (c, h) => bus.set(c, h), emit: (c, d) => bus.get(c)?.(d) } };
	assert.equal(openModelSelector(pi, "x"), false, "no plugin: Pi's /model");
	pi.events.on(OPEN_EVENT, (r) => { seen.push(r.search); r.handled = true; });
	assert.equal(openModelSelector(pi, "opus"), true); assert.deepEqual(seen, ["opus"]);
});

test("the SmartEditor wraps Pi's onSubmit: /model opens ours, other text reaches Pi; Ctrl+L opens ours", async () => {
	const { default: smartEditor } = await import("../../plugins/editor/index.ts");
	const { initTheme, getEditorTheme } = await import("@earendil-works/pi-coding-agent").then(async m => ({ ...m, getEditorTheme: (await import("../../node_modules/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js")).getEditorTheme }));
	const { KeybindingsManager, setKeybindings } = await import("@earendil-works/pi-tui");
	const { KEYBINDINGS } = await import("../../node_modules/@earendil-works/pi-coding-agent/dist/core/keybindings.js");
	initTheme(); const kb = new KeybindingsManager(KEYBINDINGS); setKeybindings(kb);
	const handlers = new Map(), bus = new Map(), opened = [];
	let factory;
	smartEditor({ on: (n, h) => handlers.set(n, h), events: { on: (c, h) => bus.set(c, h), emit: (c, d) => bus.get(c)?.(d) } });
	handlers.get("session_start")({}, { mode: "tui", ui: { setEditorComponent: (f) => { factory = f; } } });
	bus.set(OPEN_EVENT, (r) => { opened.push(r.search ?? ""); r.handled = true; });
	const ed = factory({ requestRender() {}, terminal: { rows: 30, columns: 80 } }, getEditorTheme(), kb);
	const toPi = [];
	ed.onSubmit = (t) => toPi.push(t); // what Pi does after the factory
	ed.onSubmit("/model opus"); ed.onSubmit("/model"); ed.onSubmit("hello");
	assert.deepEqual(opened, ["opus", ""]); assert.deepEqual(toPi, ["hello"]);
	ed.handleInput("\x0c"); assert.deepEqual(opened, ["opus", "", ""], "ctrl+l");
});

// brook 12-19 (tools): saving desk then meta left only {"role":"meta"} in models-apply.json, so a desk session missed its
// switch. Each role keeps its own save time.
test("saving two roles back to back switches both; an old one-role file still applies", async () => {
	fresh();
	const d = session("desk"), m = session("meta");
	await d.fire("session_start"); await m.fire("session_start");
	setRole("desk", gemini); setRole("meta", gemini);
	await d.tick(); await m.tick();
	assert.equal(d.s.model.id, "gemini-4-neon", "desk still switches after a later meta save");
	assert.equal(m.s.model.id, "gemini-4-neon");
	const w = session("worker"); await w.fire("session_start");
	writeFileSync(join(process.env.PHI_HOME, "models-apply.json"), JSON.stringify({ role: "worker", at: Date.now() + 1000 }));
	setRole("scout", gemini); // keeps the older file's worker stamp
	await w.tick(); assert.equal(w.s.model.id, "claude-opus-5-5", "worker's list is unchanged, but the stamp is read");
	assert.ok(JSON.parse(readFileSync(join(process.env.PHI_HOME, "models-apply.json"), "utf8")).roles.worker, "older stamp kept per role");
});
