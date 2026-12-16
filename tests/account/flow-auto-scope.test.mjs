// @area models @speed commit
// 2026-12-16: "Auto's model order = brook's Pi scoped models (settings.json enabledModels, in order), with provider
// affinity. No hard-coded model list." Rules: Auto's candidates are enabledModels in saved order minus Auto itself; on
// failure it tries the same model's other accounts, then the next scoped model of the same provider, then the next
// provider in list order; a model picked by hand never moves; an empty or Auto-only scope falls back to the provider
// defaults with a notice. Properties over random scopes and failure sequences against chain.ts config() + decide().
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { check, fc } from "../helpers/props.mjs";
process.env.PHI_HOME = mkdtempSync(join(tmpdir(), "phi-auto-scope-"));
const agent = process.env.PI_CODING_AGENT_DIR = mkdtempSync(join(tmpdir(), "phi-auto-scope-agent-"));
const { config } = await import("../../plugins/account/chain.ts");
const { decide } = await import("../../plugins/account/route-decide.ts");
const { ROUTING_DEFAULTS } = await import("../../plugins/account/routing-spec.ts");

const AUTO = "phi-auto/auto";
const CLAUDE = ["phi-anthropic/claude-opus-5-5", "phi-anthropic/claude-sonnet-5", "phi-anthropic/claude-haiku-4-5"];
const CODEX = ["phi-codex/gpt-6.2-sol", "phi-codex/gpt-6.3-astra"];
const CATALOG = [...CLAUDE, ...CODEX, AUTO].map(k => { const [provider, id] = k.split("/"); return { provider, id }; });
const familyOf = k => k.startsWith("phi-codex/") ? "codex" : "claude";
const ACCTS = [{ id: "a1", family: "claude", usable: true }, { id: "a2", family: "claude", usable: true }, { id: "x1", family: "codex", usable: true }];
const NOW = 1e12, HOUR = 3600_000;

let clock = 1e9;
const setScope = list => { const f = join(agent, "settings.json"); writeFileSync(f, JSON.stringify(list === undefined ? {} : { enabledModels: list })); clock += 10; utimesSync(f, clock, clock); };
/** The scope as Pi resolves it here: exact keys, and "phi-codex/*" for every codex model; first match wins, no repeats. */
const expand = list => [...new Set(list.flatMap(p => p === "phi-codex/*" ? CODEX : [p]))];
/** Rule 2's order: scoped models grouped by provider, providers in order of first appearance. */
const grouped = keys => { const fams = [...new Set(keys.map(familyOf))]; return fams.flatMap(f => keys.filter(k => familyOf(k) === f)); };

const scopeArb = fc.shuffledSubarray([...CLAUDE, ...CODEX, AUTO, "phi-codex/*"], { minLength: 1 }).filter(s => expand(s).some(k => k !== AUTO));
const stepArb = fc.record({ scope: fc.constantFrom("model", "account") });

test("Auto uses only scoped models, same provider before the next, and walks them as failures pile up", () => {
	check(fc.property(scopeArb, fc.array(stepArb, { maxLength: 8 }), (scope, steps) => {
		setScope(scope);
		const want = grouped(expand(scope).filter(k => k !== AUTO));
		const { models } = config(CATALOG);
		assert.deepEqual(models.map(m => m.model), want, "Auto's order is the scope grouped by provider");
		const events = [];
		for (const s of steps) {
			const d = decide(models, ACCTS, events, NOW, [], "me", ROUTING_DEFAULTS);
			const open = want.find(k => decide([{ model: k, family: familyOf(k) }], ACCTS, events, NOW, [], "me", ROUTING_DEFAULTS));
			if (!d) { assert.equal(open, undefined, `${open} could serve`); return; }
			assert.ok(want.includes(d.model), `${d.model} is outside the scope`);
			assert.equal(d.model, open, "the first scoped model, by provider, that still has an account");
			events.push({ v: 1, at: NOW - 1, account: d.account, model: d.model, kind: "limit", scope: s.scope, until: NOW + HOUR });
		}
	}), 200);
});

test("a model picked by hand never changes, whatever the scope", () => {
	check(fc.property(scopeArb, fc.constantFrom(...CLAUDE, ...CODEX), fc.array(fc.constantFrom("a1", "a2", "x1"), { maxLength: 3 }), (scope, pick, out) => {
		setScope(scope);
		const events = out.map(account => ({ v: 1, at: NOW - 1, account, model: pick, kind: "limit", scope: "account", until: NOW + HOUR }));
		const d = decide(config(CATALOG).models, ACCTS, events, NOW, [], "me", ROUTING_DEFAULTS, { locked: { model: pick, family: familyOf(pick) } });
		if (d) assert.equal(d.model, pick);
	}), 100);
});

test("an empty or Auto-only scope falls back to the provider defaults, with a notice", () => {
	for (const scope of [undefined, [], [AUTO]]) {
		setScope(scope);
		const c = config(CATALOG);
		assert.ok(c.models.length > 0, "the defaults are used");
		assert.match(c.notice ?? "", /scope/i, `${JSON.stringify(scope)}: says it fell back`);
	}
	setScope([CODEX[0]]);
	assert.equal(config(CATALOG).notice, undefined, "no notice when the scope names a model");
});

test("a scope edit reaches the next decision (no stale copy)", () => {
	setScope([CLAUDE[1]]);
	assert.deepEqual(config(CATALOG).chain, [CLAUDE[1]]);
	setScope([CODEX[1], CLAUDE[0]]);
	assert.deepEqual(config(CATALOG).chain, [CODEX[1], CLAUDE[0]]);
});

// Follow-up 2026-12-16: "A scoped model whose provider Auto can't route must not be skipped silently: one-line notice at
// session start naming each such model (once per session, not per request)."
test("a scoped model Auto cannot route is named once per session at start", async () => {
	const { default: register } = await import("../../plugins/account/chain.ts");
	const other = [{ provider: "other", id: "big" }, { provider: "amazon-bedrock", id: "nova" }];
	setScope([CLAUDE[0], "other/big", "amazon-bedrock/nova"]);
	const handlers = {}, notes = [];
	register({ on: (n, f) => handlers[n] = f, registerVirtualModel() {}, events: { on() {} } });
	const all = [...CATALOG, ...other];
	const ctx = { model: { provider: "phi-auto", id: "auto" }, ui: { notify: t => notes.push(t) }, sessionManager: { getSessionId: () => "s" }, modelRegistry: { getAll: () => all, find: (p, id) => all.find(m => m.provider === p && m.id === id) } };
	for (const reason of ["startup", "reload"]) handlers.session_start({ reason }, ctx);
	const told = notes.filter(n => /cannot route/.test(n));
	assert.equal(told.length, 1, "once per session");
	assert.match(told[0], /other\/big/); assert.match(told[0], /amazon-bedrock\/nova/);
	assert.equal(told[0].includes("\n"), false, "one line");
});
