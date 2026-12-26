// @area models @speed pr
// @passes-on-base it reads the names from provider-ids.ts, so it passes under either set; provider-ids.test.mjs pins the new names
// 2026-12-16: "Cmd+P must step only through Pi's scoped models (settings.json enabledModels), in Pi's order; today it
// drifts to other models." Pi owns the scope (docs/extensions.md ctx.scopedModels, keybindings.md app.model.cycleForward):
// it is resolved from enabledModels at start, /scoped-models changes it for this session, Ctrl+P walks it in order, and a
// session's model changes only by its own pick. The cause was account/model-sync.ts: any session's pick (a cycle, /model,
// an agent role, a worker's model, the phone) was set into every other session within 2 s. These tests run real Pi
// sessions with the account plugin loaded and hold Pi's rule.
import "./phi-host.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { check, fc } from "../helpers/props.mjs";
delete process.env.PI_SUBAGENT_CHILD;
process.env.PHI_HOME = mkdtempSync(join(tmpdir(), "phi-cycle-"));
process.env.PI_CODING_AGENT_DIR = mkdtempSync(join(tmpdir(), "phi-cycle-agent-"));
const { piSession, say } = await import("../helpers/pi-session.mjs");
const { default: register } = await import("../../plugins/account/chain.ts");
const { resolveModelScopeWithDiagnostics } = await import("@earendil-works/pi-coding-agent");

const key = m => `${m.provider}/${m.id}`;
const ENABLED = ["anthropic/claude-opus-5-5", "anthropic/claude-haiku-4-5", "anthropic/claude-sonnet-5"];
const OUTSIDE = "anthropic/claude-fable-5-2";
const { PROVIDERS } = await import("../../plugins/shared/provider-ids.ts");
const PINNED = `${PROVIDERS.anthropic.current}/claude-opus-5-5`, CODEX = `${PROVIDERS.codex.current}/gpt-6.3-astra`, AUTO = `${PROVIDERS.auto.current}/auto`;
const modelFixture = pi => {
	for (const [provider, id] of [[PROVIDERS.anthropic.current, "claude-opus-5-5"], [PROVIDERS.codex.current, "gpt-6.3-astra"]]) {
		pi.registerProvider(provider, { api: "openai-completions", baseUrl: "https://example.invalid", apiKey: "test", models: [{ id, name: id, reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 500000, maxTokens: 1000 }] });
	}
};
writeFileSync(join(process.env.PI_CODING_AGENT_DIR, "settings.json"), JSON.stringify({ enabledModels: ENABLED }));

/** A real Pi session scoped the way Pi's main.ts scopes it: enabledModels resolved against the available catalogue. */
async function scoped(t, patterns = ENABLED) {
	const h = await piSession(t, () => say("ok"), { extensions: [modelFixture, register] });
	const rt = h.session.modelRuntime, find = k => { const [p, ...id] = k.split("/"); return rt.getModel(p, id.join("/")); };
	h.setScope = async ids => h.session.setScopedModels((await resolveModelScopeWithDiagnostics(ids, rt)).scopedModels);
	await h.setScope(patterns);
	h.find = find;
	await h.session.setModel(h.session.scopedModels[0].model);
	return h;
}

test("a pick in one session never moves another session's model (the drift brook saw)", { timeout: 30_000 }, async t => {
	const a = await scoped(t), b = await scoped(t);
	await b.session.cycleModel("forward");
	const mine = key(b.session.model);
	assert.equal(mine, ENABLED[1], "b cycled in Pi's order");
	await a.session.setModel(a.find(OUTSIDE)); // a picks a model outside the scope (/model, an agent role, a worker)
	await b.session.reload(); // the old sync read the shared pick at session_start
	assert.equal(key(b.session.model), mine, "b's model is still its own pick");
	await b.session.cycleModel("forward");
	assert.equal(key(b.session.model), ENABLED[2], "b's next Ctrl+P is the next scoped model");
});

// Pi's _cycleScopedModel: the scoped list, in order, that has auth; from a model not in it, forward goes to the first.
const expectNext = (scope, current, dir) => {
	const i = scope.indexOf(current);
	if (i < 0) return dir === "forward" ? scope[0] : scope.at(-1);
	if (scope.length === 1) return current;
	return scope[(i + (dir === "forward" ? 1 : -1) + scope.length) % scope.length];
};
const SCOPES = [ENABLED, [ENABLED[2], ENABLED[0]], ["anthropic/claude-sonnet-5", OUTSIDE, "anthropic/claude-haiku-4-5", "anthropic/claude-opus-5-5"], [OUTSIDE]];
const op = fc.oneof(
	fc.constantFrom("forward", "backward").map(dir => ({ kind: "cycle", dir })),
	fc.constantFrom(...SCOPES.keys()).map(i => ({ kind: "scope", i })),
	fc.constant({ kind: "reload" }),
	fc.constantFrom(OUTSIDE, ...ENABLED).map(model => ({ kind: "other", model })),
);

test("property: over any cycles, /scoped-models changes, reloads and picks in other sessions, Ctrl+P stays in the scope in Pi's order", { timeout: 120_000 }, async t => {
	const me = await scoped(t), other = await scoped(t);
	await check(fc.asyncProperty(fc.array(op, { minLength: 1, maxLength: 10 }), async ops => {
		await me.setScope(ENABLED); await me.session.setModel(me.find(ENABLED[0]));
		for (const o of ops) {
			const scope = me.session.scopedModels.map(s => key(s.model)), before = key(me.session.model);
			if (o.kind === "cycle") {
				await me.session.cycleModel(o.dir);
				assert.equal(key(me.session.model), expectNext(scope, before, o.dir), `${o.dir} from ${before} in [${scope}]`);
				assert.ok(scope.includes(key(me.session.model)), "a cycle lands in the scope");
			} else if (o.kind === "scope") {
				await me.setScope(SCOPES[o.i]); // what /scoped-models does: this session's list, in the picker's order
				assert.deepEqual(me.session.scopedModels.map(s => key(s.model)), SCOPES[o.i], "phi leaves Pi's scope as set");
				assert.equal(key(me.session.model), before, "a scope change alone does not move the model");
			} else if (o.kind === "reload") {
				await me.session.reload();
				assert.deepEqual(me.session.scopedModels.map(s => key(s.model)), scope, "a reload keeps the scope");
				assert.equal(key(me.session.model), before, "a reload keeps the model");
			} else {
				await other.session.setModel(other.find(o.model));
				await other.session.reload(); // the other session's start and tick
				await me.session.reload();
				assert.equal(key(me.session.model), before, "another session's pick does not reach this one");
			}
		}
	}), 25);
});

// 2026-12-16: "a session pinned to phi-anthropic cannot be switched by another session's change or by Auto".
test("property: picks of Codex, Auto or Claude in another session cannot move pinned Claude", { timeout: 30_000 }, async t => {
	const me = await scoped(t, [PINNED]), other = await scoped(t);
	await check(fc.asyncProperty(fc.array(fc.constantFrom(CODEX, AUTO, OUTSIDE), { minLength: 1, maxLength: 8 }), async picks => {
		await me.session.setModel(me.find(PINNED));
		for (const model of picks) {
			await other.session.setModel(other.find(model));
			assert.equal(key(other.session.model), model);
			await me.session.reload();
			assert.equal(key(me.session.model), PINNED, `pinned session after another session selected ${model}`);
		}
	}), 25);
});
