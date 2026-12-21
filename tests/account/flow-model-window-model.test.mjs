// @area models @speed commit
// brook 2026-12-10 (invariants report, gap #1): "Model and context window across reload: a fast-check model test over pick,
// reload, turn-end, scope change and fast-mode rejection. It must reproduce e1c3ba9d, d6605193 and bd46152d."
// The real chain plugin (account/chain.ts) and context cap run against a fake Pi: a catalog that hands out fresh model
// objects, one session model object, handlers re-registered on every reload (the catalog object outlives it).
//  W1 after a pick, a reload or a turn edge, the session's model reads window = min(real, limit) if scoped, else real;
//     every catalog lookup reads the same (e1c3ba9d: an older code's wrap survived reload; d6605193: a stale object
//     handed in during a turn; bd46152d: a picked object built under an old cap);
//  W2 a model Anthropic refused fast mode for stays refused after any reload or restart (b7358111).
// Reproduced by reverting each fix in place (paths moved since): see docs/method/properties.md.
import "./phi-host.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { check, fc } from "../helpers/props.mjs";
process.env.PHI_HOME = mkdtempSync(join(tmpdir(), "phi-window-model-"));
// brook 12-20 (one model rule): models.yaml models are scoped too; this test drives scope by enabledModels alone, so its
// models.yaml names none of the catalog; Pi's enabledModels is only a UI scope and is never a routing source.
writeFileSync(join(process.env.PHI_HOME, "models.yaml"), "desk:\n  - other/none\n");
const agent = process.env.PI_CODING_AGENT_DIR = mkdtempSync(join(tmpdir(), "phi-window-agent-"));
const { default: register } = await import("../../plugins/account/chain.ts");
const { contextLimit } = await import("../../plugins/account/context-cap.ts");
const fast = await import("../../plugins/core/fast-mode.ts");

const CATALOG = [["phi-anthropic", "claude-opus-5-5", 1_000_000], ["phi-anthropic", "claude-haiku-4-5", 200_000], ["phi-codex", "gpt-6", 400_000], ["other", "big", 2_000_000]];
const SCOPES = [["*"], ["phi-anthropic/claude-opus-5-5"], ["phi-codex/*"], [], ["phi-anthropic/*", "other/big"]];
const LIMITS = [220_000, 250_000, 180_000];
class Models { getModels() { return CATALOG.map(([provider, id, contextWindow]) => ({ provider, id, contextWindow, api: "anthropic-messages" })); } getAllModels() { return this.getModels(); } }
const inScope = (scope, m) => scope.some(p => p.endsWith("*") ? `${m.provider}/${m.id}`.startsWith(p.slice(0, -1)) : p === `${m.provider}/${m.id}`);
const want = (w, m) => { const real = CATALOG.find(([p, id]) => p === m.provider && id === m.id)[2]; return inScope(w.scope, m) ? Math.min(real, w.limit) : real; };

let clock = 1e9;
const setScope = s => { const f = join(agent, "settings.json"); writeFileSync(f, JSON.stringify({ enabledModels: s })); clock += 10; utimesSync(f, clock, clock); };
const setLimit = n => { const f = join(agent, "context-limit.json"); writeFileSync(f, JSON.stringify({ base: n })); clock += 10; utimesSync(f, clock, clock); };

function world(scope, limit) {
	setScope(scope); setLimit(limit);
	const models = new Models(), registry = { runtime: { models }, find: (p, id) => models.getAllModels().find(m => m.provider === p && m.id === id), getAll: () => models.getAllModels() };
	const w = { scope, limit, registry, models, handlers: {}, model: registry.find("phi-anthropic", "claude-opus-5-5"), refused: new Set() };
	w.ctx = () => ({ model: w.model, modelRegistry: registry, ui: { notify() {} }, sessionManager: { getSessionId: () => "s" } });
	w.fire = (ev, e = {}) => { for (const f of w.handlers[ev] ?? []) f(e, w.ctx()); };
	w.load = () => { w.handlers = {}; register({ on: (n, f) => (w.handlers[n] ??= []).push(f), registerVirtualModel() {}, events: { on() {} } }); w.fire("session_start", { reason: "reload" }); };
	w.load();
	return w;
}
const pickOf = i => { const [provider, id, contextWindow] = CATALOG[i % CATALOG.length]; return { provider, id, contextWindow, api: "anthropic-messages" }; };
const STALE = [123, 200_000, 220_000, undefined];

const ops = [
	fc.record({ op: fc.constant("pick"), i: fc.nat(3), stale: fc.constantFrom(...STALE) }),
	fc.record({ op: fc.constant("reload"), oldWrap: fc.boolean(), restart: fc.boolean() }),
	fc.record({ op: fc.constant("turn"), stale: fc.constantFrom(...STALE) }),
	fc.record({ op: fc.constant("scope"), s: fc.nat(SCOPES.length - 1) }),
	fc.record({ op: fc.constant("limit"), n: fc.nat(LIMITS.length - 1) }),
	fc.record({ op: fc.constant("fastReject"), i: fc.nat(3) }),
];

function step(w, o) {
	if (o.op === "pick") { const m = pickOf(o.i); if (o.stale) m.contextWindow = o.stale; w.model = m; w.fire("model_select", { model: m, source: "set" }); }
	if (o.op === "reload") {
		// e1c3ba9d: what older code left on the long-lived catalog: own-property wraps capping at 200K, marked true.
		if (o.oldWrap) { for (const n of ["getModels", "getAllModels"]) { const orig = Models.prototype[n]; w.models[n] = (...a) => orig.apply(w.models, a).map(m => m.contextWindow > 200_000 ? { ...m, contextWindow: 200_000 } : m); } w.models[Symbol.for("phi.contextCap")] = true; delete w.models[Symbol.for("phi.contextCap.orig")]; }
		// A restart: a new process, so in-memory fast-mode sets are gone (globalThis survives only a /reload).
		if (o.restart) fast.setFastModeEnabled(false), fast.setFastModeEnabled(true);
		w.load();
	}
	if (o.op === "turn") { if (o.stale) w.model.contextWindow = o.stale; for (const ev of ["turn_start", "message_end", "turn_end", "agent_end"]) w.fire(ev, { message: { role: "user" } }); }
	if (o.op === "scope") { w.scope = SCOPES[o.s]; setScope(w.scope); w.dirty = true; }
	if (o.op === "limit") { w.limit = LIMITS[o.n]; setLimit(w.limit); w.dirty = true; }
	if (o.op === "fastReject") { const m = pickOf(o.i); fast.recordFastModeFallback(m); w.refused.add(`${m.provider}/${m.id}`); }
}

test("W1+W2: window = min(real, limit) iff scoped, after any pick, reload and turn edge; fast refusals stick", () => {
	fast.setFastModeEnabled(true);
	check(fc.property(fc.nat(SCOPES.length - 1), fc.nat(LIMITS.length - 1), fc.array(fc.oneof(...ops), { maxLength: 14 }), (s, l, seq) => {
		fast.clearFastModeFallbacks();
		const w = world(SCOPES[s], LIMITS[l]);
		const trace = [];
		for (const o of seq) {
			step(w, o); trace.push(JSON.stringify(o));
			// Scope and limit edits apply on the next pick, reload or turn edge, not in between.
			if (o.op === "scope" || o.op === "limit") continue;
			if (o.op === "fastReject") { for (const k of w.refused) assert.ok(fast.fastModeFellBack({ provider: k.split("/")[0], id: k.split("/")[1] }), `W2 ${k}: ${trace.join(" ")}`); continue; }
			assert.equal(contextLimit(), w.limit);
			assert.equal(w.model.contextWindow, want(w, w.model), `W1 session ${w.model.provider}/${w.model.id}: ${trace.join(" ")}`);
			if (o.op === "reload") for (const m of w.models.getAllModels()) assert.equal(m.contextWindow, want(w, m), `W1 catalog ${m.provider}/${m.id}: ${trace.join(" ")}`);
			for (const k of w.refused) assert.ok(fast.fastModeFellBack({ provider: k.split("/")[0], id: k.split("/")[1] }), `W2 ${k}: ${trace.join(" ")}`);
		}
	}), 200);
});
