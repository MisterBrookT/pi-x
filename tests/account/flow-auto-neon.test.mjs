// @area models @speed commit
// brook 2026-12-21: "Auto routes Gemini 4 Neon first: Neon -> Fable 5.2 -> Opus 5.5 -> Astra 6.3 (the order of
// settings.json enabledModels). A Neon limit costs at most one failed request, then Auto stays on Fable until Neon's
// reset time and comes back to Neon after it. Footer shows 'Auto: Fable 5.2' while Neon is out." Also: 'fetch failed'
// alone is not a limit unless agy's quota says 0 left; a Claude account-scope limit skips both Fable and Opus to Astra.
import "./phi-host.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
delete process.env.PI_SUBAGENT_CHILD; delete process.env.PI_SUBAGENT_PARENT_SESSION;
const home = process.env.PHI_HOME = mkdtempSync(join(tmpdir(), "phi-auto-neon-"));
process.env.HOME = mkdtempSync(join(tmpdir(), "phi-auto-neon-home-"));
// No agy token file (agy keeps its login elsewhere on brook's Mac, tools 12-21): signed in = `agy login --status` exits 0.
const bin = join(home, "agy"); writeFileSync(bin, "#!/bin/sh\n[ \"$1\" = login ] && exit 0\nexit 0\n"); chmodSync(bin, 0o700); process.env.PHI_AGY = bin;
const agent = process.env.PI_CODING_AGENT_DIR = mkdtempSync(join(tmpdir(), "phi-auto-neon-agent-"));
writeFileSync(join(agent, "settings.json"), "{}"); // explicit scratch scope: no enabledModels, so every available model is eligible
const NEON = "antigravity-acp/gemini-4-neon", FABLE = "phi-anthropic/claude-fable-5-2", OPUS = "phi-anthropic/claude-opus-5-5", ASTRA = "phi-codex/gpt-6.3-astra";
(await import("../helpers/auto-list.mjs")).setAutoList([NEON, FABLE, OPUS, ASTRA]);
writeFileSync(join(home, "config.json"), JSON.stringify({ accounts: [{ id: "own", label: "own" }, { id: "cx", label: "cx", provider: "codex", dir: home }] }));
writeFileSync(join(home, "auth.json"), "{}");
const { seed } = await import("../helpers/phi-state.mjs");
const { logClear } = await import("../../plugins/shared/phidb.ts");
const { default: register, config } = await import("../../plugins/account/chain.ts");
const { setRole } = await import("../../plugins/shared/role-models.ts");
const { agyOutcome } = await import("../../plugins/account/agy.ts");
const { decide } = await import("../../plugins/account/route-decide.ts");
const { evidence, readEvents } = await import("../../plugins/account/route-log.ts");

const NAMES = { [NEON]: "Gemini Neon", [FABLE]: "Fable 5.2", [OPUS]: "Opus 5.5", [ASTRA]: "GPT-6.3 Astra" };
const CATALOG = [NEON, FABLE, OPUS, ASTRA, "phi-auto/auto"].map(k => { const [provider, id] = k.split("/"); return { provider, id, name: NAMES[k] }; });
const REAL = "Antigravity quota exceeded (resets at 2026-12-19T19:15:04Z, retry in 1h55m48.430075061s)";
const agyQuota = (left, resetsAt) => seed(home, "agy-usage", { checkedAt: Date.now(), left, fiveHourLeft: left, fiveHourResetsAt: resetsAt, resetsAt });

function harness(entries = []) {
	const h = {}, bus = new Map(), set = [];
	let vm;
	register({ on: (n, f) => { h[n] = f; }, registerVirtualModel: v => { vm = v; }, events: { on: (n, f) => bus.set(n, f), emit: (n, d) => bus.get(n)?.(d) }, sendMessage() {}, setModel: async m => { set.push(m); return true; } });
	const ctx = { model: { provider: "phi-auto", id: "auto" }, sessionManager: { getSessionId: () => "s1", getEntries: () => entries }, modelRegistry: { getAll: () => CATALOG, find: (p, id) => CATALOG.find(m => m.provider === p && m.id === id) } };
	const routed = async () => { const m = (await vm.route({}, ctx)).model; return `${m.provider}/${m.id}`; };
	const label = () => { const q = {}; bus.get("phi:auto-model:query")(q); return `Auto: ${q.model.name}`; };
	const fail = async (errorMessage, entry) => { h.turn_end({ message: { role: "assistant", stopReason: "error", errorMessage }, messageEntryId: entry }, ctx); return h.agent_before_settle({ outcome: "error" }, ctx); };
	return { h, ctx, routed, label, fail, set };
}

// Auto routes over the session's own role list. A session with no phi-agent entry (a repo session started by hand) or
// with role "pi" is plain; desk and meta use theirs. The lists differ here so each route names its list.
test("Auto routes over the session's role list: no role or pi is plain, desk and meta use theirs", async () => {
	const list = keys => keys.map(k => { const [provider, id] = k.split("/"); return { provider, id }; });
	setRole("desk", list([FABLE, OPUS])); setRole("meta", list([OPUS, ASTRA]));
	const agent = role => [{ type: "custom", customType: "phi-agent", data: { role } }];
	assert.equal(await harness().routed(), NEON, "no phi-agent entry: the plain list");
	assert.equal(await harness(agent("pi")).routed(), NEON, "role pi: the plain list");
	assert.equal(await harness(agent("desk")).routed(), FABLE);
	assert.equal(await harness(agent("meta")).routed(), OPUS);
	assert.deepEqual(config(CATALOG, "meta").chain, [OPUS, ASTRA]);
	assert.deepEqual(config(CATALOG).chain, [NEON, FABLE, OPUS, ASTRA], "the default role is plain");
});

// A subagent child runs the model it was launched with: nothing here sets a model or retries on another one.
test("a subagent child on its launch model is never moved by Auto's failover", async () => {
	process.env.PI_SUBAGENT_CHILD = "1";
	try {
		const t = harness([{ type: "custom", customType: "phi-agent", data: { role: "worker" } }]);
		t.ctx.model = CATALOG.find(m => `${m.provider}/${m.id}` === ASTRA);
		await t.h.session_start({ reason: "startup" }, t.ctx);
		await t.h.before_agent_start({}, t.ctx);
		assert.equal(await t.fail("429 rate limit", "c1"), undefined, "no retry on another model");
		assert.deepEqual(t.set, [], "no model is set");
	} finally { delete process.env.PI_SUBAGENT_CHILD; }
});

test("Neon is in Auto's chain, first, in the scope's order", () => {
	assert.deepEqual(config(CATALOG).chain, [NEON, FABLE, OPUS, ASTRA]);
	assert.deepEqual(config(CATALOG).skipped, []);
	assert.ok(evidence().some(a => a.id === "google-agy" && a.family === "google" && a.usable), "google-agy is an account of the route");
});

test("a Neon quota error costs one request: Auto moves to Fable until Neon's reset, footer says 'Auto: Fable 5.2', then back to Neon", async () => {
	logClear("route-event", home); agyQuota(40);
	const t = harness();
	await t.h.before_agent_start({}, t.ctx);
	assert.equal(await t.routed(), NEON);
	const reset = new Date(Date.now() + 2 * 3600_000).toISOString();
	const r = await t.fail(`Antigravity quota exceeded (resets at ${reset}, retry in 1h59m0s)`, "e1");
	assert.equal(r?.continue, true, "the failed request is retried on the next model at once");
	assert.deepEqual(r.entries[1].data, { effective: FABLE });
	const ev = readEvents(home).filter(e => e.model === NEON);
	assert.equal(ev.length, 1); assert.equal(ev[0].account, "google-agy"); assert.equal(ev[0].scope, "account");
	assert.equal(ev[0].until, Date.parse(reset), "remembered until agy's reset");
	assert.equal(await t.routed(), FABLE, "the next request goes to Fable, no second Neon attempt");
	assert.equal(t.label(), "Auto: Fable 5.2");
	// After the reset, a fresh agy reading with quota brings Neon back.
	const after = Date.parse(reset) + 60_000, accts = evidence().map(a => a.id === "google-agy" ? { ...a, left: 90, readAt: after } : a);
	const models = config(CATALOG).models;
	assert.equal(decide(models, accts, readEvents(home), Date.parse(reset) - 60_000, [], "s1")?.model, FABLE, "still Fable before the reset");
	assert.equal(decide(models, accts, readEvents(home), after, [], "s1")?.model, NEON, "back to Neon after the reset");
});

test("the real agy quota text is a limit; 'fetch failed' is one only when agy's quota says 0 left", () => {
	const now = Date.parse("2026-12-19T17:19:16Z");
	assert.deepEqual(agyOutcome(REAL, undefined, now), { kind: "limit", scope: "account", reset: Date.parse("2026-12-19T19:15:04Z") });
	assert.equal(agyOutcome("quota exceeded: RESOURCE_EXHAUSTED", undefined, now)?.kind, "limit");
	assert.equal(agyOutcome("fetch failed", { left: 40 }, now), undefined);
	assert.equal(agyOutcome("fetch failed", undefined, now), undefined);
	assert.deepEqual(agyOutcome("fetch failed", { left: 0, resetsAt: "2026-12-20T10:15:04Z" }, now), { kind: "limit", scope: "account", reset: Date.parse("2026-12-20T10:15:04Z") });
});

test("a plain 'fetch failed' on Neon with quota left records nothing; with agy at 0 left it moves to Fable", async () => {
	logClear("route-event", home); agyQuota(40);
	const t = harness();
	await t.h.before_agent_start({}, t.ctx);
	assert.equal(await t.routed(), NEON);
	await t.fail("fetch failed", "e1");
	assert.equal(readEvents(home).length, 0, "a network error is not a limit");
	assert.equal(await t.routed(), NEON);
	agyQuota(0, new Date(Date.now() + 3600_000).toISOString());
	assert.equal(await t.routed(), FABLE, "agy's own reading at 0 already skips Neon");
});

test("a Claude account-scope limit skips both Fable and Opus, straight to Astra; a model-scope one only that model", () => {
	const now = Date.now(), models = config(CATALOG).models.filter(m => m.family !== "google");
	const accts = [{ id: "own", family: "claude", usable: true }, { id: "cx", family: "codex", usable: true }];
	const ev = (model, scope) => [{ v: 1, at: now, account: "own", model, kind: "limit", scope, until: now + 3600_000 }];
	assert.equal(decide(models, accts, ev(FABLE, "account"), now, [], "s")?.model, ASTRA);
	assert.equal(decide(models, accts, ev(FABLE, "model"), now, [], "s")?.model, OPUS);
});
