// @area models @speed commit
// @passes-on-base config PR 2a: fixture moved from the old accounts.json/knobs form to config.json (strict schema), behavior unchanged
// One global Auto route for every session (brook 11-09), now the scoped models with per-session accounts (brook 11-16). Manual picks stay out of it.
import "./phi-host.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { logRead as __lr, logClear as __lc } from "../../plugins/shared/phidb.ts";
import { phiState, seed } from "../helpers/phi-state.mjs";
import { PROVIDERS } from "../../plugins/shared/provider-ids.ts";

const CLAUDE = PROVIDERS.anthropic.current, CODEX = PROVIDERS.codex.current, AUTO = PROVIDERS.auto.current;
const routeEvents = h => __lr("route-event", 0, h).map(r => r.data);
process.env.PHI_HOME = mkdtempSync(join(tmpdir(), "route-global-"));
// The default order: Opus then Sol.
const agent = process.env.PI_CODING_AGENT_DIR = mkdtempSync(join(tmpdir(), "route-global-agent-"));
writeFileSync(join(agent, "settings.json"), "{}"); // explicit scratch scope: no enabledModels, every registered model is eligible
process.env.PHI_AGY = ""; // no Google row: these accounts are Claude and Codex only
const DEFAULT_MODELS = [{ model: `${CLAUDE}/claude-opus-5-5`, family: "claude" }, { model: `${CODEX}/gpt-6.2-sol`, family: "codex" }];
(await import("../helpers/auto-list.mjs")).setAutoList(DEFAULT_MODELS.map(m => m.model));
const { default: register, evidence } = await import("../../plugins/account/chain.ts");
const [OPUS, SOL] = DEFAULT_MODELS.map(s => s.model);
// The registry Auto reads its eligible models from: the two role models, nothing else.
const CATALOG = DEFAULT_MODELS.map(({ model }) => { const [provider, id] = model.split("/"); return { provider, id }; });
const registry = { getAll: () => CATALOG, find: (provider, id) => CATALOG.find(m => m.provider === provider && m.id === id) ?? { provider, id } };
const routeOf = async (vm, ctx) => (await vm.route({}, ctx)).model;

test("a manual pick: quota, 5xx and timeout errors never switch the model or write the Auto route", async () => {
	const handlers = {}, switches = [];
	register({ on: (n, f) => handlers[n] = f, setModel: async m => switches.push(m) });
	const ctx = { model: { provider: CLAUDE, id: "claude-fable-5-2" }, modelRegistry: { find: () => ({}) } };
	for (const errorMessage of ["429 quota exceeded", "500 internal error", "timeout"]) {
		await handlers.before_agent_start({}, ctx);
		handlers.turn_end({ message: { role: "assistant", stopReason: "error", errorMessage }, messageEntryId: "failed" }, ctx);
		assert.equal(await handlers.agent_before_settle({ outcome: "error" }, ctx), undefined);
	}
	assert.deepEqual(switches, []);
	assert.equal((phiState(process.env.PHI_HOME, "route.json") !== undefined), false);
});

test("on Auto, 5xx and timeouts never move the route; only a quota error does", async () => {
	writeFileSync(join(process.env.PHI_HOME, "config.json"), JSON.stringify({ accounts: [{ id: "own", label: "own" }, { id: "cx", label: "cx", provider: "codex", dir: process.env.PHI_HOME }] })); writeFileSync(join(process.env.PHI_HOME, "auth.json"), "{}");
	const handlers = {}; let vm;
	register({ on: (n, f) => handlers[n] = f, registerVirtualModel: v => vm = v });
	const ctx = { model: { provider: AUTO, id: "auto" }, sessionManager: { getSessionId: () => "s" }, modelRegistry: registry };
	const { accountOrder, reportAnswer } = await import("../../plugins/account/route-log.ts");
	const fam = m => m.provider.includes("codex") ? "codex" : "claude", hit = (m, s, id, scope) => reportAnswer(`${m.provider}/${m.id}`, fam(m), s, id, { kind: "limit", scope });
	const turn = async errorMessage => {
		await handlers.before_agent_start({}, ctx);
		const routed = await routeOf(vm, ctx);
		// What the provider does on a real limit: spend the attempt and name the account in the receipt.
		if (/429/.test(errorMessage)) hit(routed, "s", "own", "model");
		handlers.turn_end({ message: { role: "assistant", stopReason: "error", errorMessage }, messageEntryId: "failed" }, ctx);
		return [`${routed.provider}/${routed.id}`, await handlers.agent_before_settle({ outcome: "error" }, ctx)];
	};
	for (const e of ["500 internal error", "timeout", "connection reset"]) assert.deepEqual(await turn(e), [OPUS, undefined]);
	const [, moved] = await turn("429 rate limit");
	assert.equal(moved.continue, true);
	assert.equal((await turn("503"))[0], SOL);
});

// A rest time in accounts-usage.json (coolUntil, written by older code) is not an input: failures live in the log.
test("account evidence: disabled and organization-denied accounts are not usable; an old 401 or an old rest time alone does not strand an account", () => {
	const now = Date.now(), home = process.env.PHI_HOME;
	writeFileSync(join(home, "config.json"), JSON.stringify({ accounts: [{ id: "ok", label: "ok" }, { id: "off", label: "off", disabled: true }, { id: "denied", label: "d" }, { id: "badauth", label: "b" }, { id: "cool", label: "c" }] }));
	seed(home, "accounts-health.json", { denied: { status: 403, reason: "oauth_org_denied", at: now }, badauth: { status: 401, reason: "unauthorized", at: now } });
	seed(home, "accounts-usage.json", { ok: { left: 50, checkedAt: now, resetsAt: new Date(now + 3600_000).toISOString() }, cool: { left: 90, coolUntil: now + 60_000 } });
	const e = evidence(now);
	assert.deepEqual(e.filter(a => a.usable).map(a => a.id), ["ok", "badauth", "cool"]);
	assert.equal(e[0].resetAt, Date.parse(new Date(now + 3600_000).toISOString()));
});

// Audit 11-13, bug 2: a limit on the first account was forgotten when the second account answered, when the final error
// text did not look like a limit, and when a second request of the same session was routed first.
test("a reported failure is written at once: kept when the next account answers, on any error text, and across a second request", async () => {
	const home = process.env.PHI_HOME;
	__lc("route-event", home); for (const f of ["route.json", "accounts-health.json", "accounts-usage.json"]) rmSync(join(home, f), { force: true });
	writeFileSync(join(home, "config.json"), JSON.stringify({ accounts: [{ id: "a", label: "a" }, { id: "b", label: "b" }, { id: "c", label: "c" }, { id: "cx", label: "cx", provider: "codex", dir: home }] })); writeFileSync(join(home, "auth.json"), "{}");
	const handlers = {}; let vm;
	register({ on: (n, f) => handlers[n] = f, registerVirtualModel: v => vm = v });
	const ctx = { model: { provider: AUTO, id: "auto" }, sessionManager: { getSessionId: () => "s2" }, modelRegistry: registry };
	const { accountOrder, reportAnswer } = await import("../../plugins/account/route-log.ts");
	const fam = m => m.provider.includes("codex") ? "codex" : "claude", hit = (m, s, id, scope) => reportAnswer(`${m.provider}/${m.id}`, fam(m), s, id, { kind: "limit", scope });
	const { readEvents } = await import("../../plugins/account/route-log.ts");
	const logged = () => readEvents(home).map(e => [e.account, e.kind, e.scope, e.model]);
	await handlers.before_agent_start({}, ctx);
	const order = m => accountOrder(`${m.provider}/${m.id}`, fam(m), "s2");
	let m = await routeOf(vm, ctx);
	assert.deepEqual(order(m), ["a", "b", "c"]);
	hit(m, "s2", "a", "model");
	assert.deepEqual(logged(), [["a", "limit", "model", OPUS]], "before the request ends");
	handlers.turn_end({ message: { role: "assistant", stopReason: "stop" }, messageEntryId: "ok" }, ctx);
	assert.deepEqual(order(await routeOf(vm, ctx)), ["b", "c"], "the next request does not start on the limited account");
	// The main request is still open when a second request of the session routes; its late report is still kept.
	m = await routeOf(vm, ctx);
	await vm.route({}, ctx);
	hit(m, "s2", "b", "account");
	assert.deepEqual(logged().at(-1), ["b", "limit", "account", OPUS]);
	// A final error that does not read like a limit (401) still moves on, because an account reported it.
	const routed = await routeOf(vm, ctx);
	assert.deepEqual([routed.id, order(routed)], ["claude-opus-5-5", ["c"]]);
	hit(routed, "s2", "c", "account");
	handlers.turn_end({ message: { role: "assistant", stopReason: "error", errorMessage: "401 unauthorized" }, messageEntryId: "e" }, ctx);
	const moved = await handlers.agent_before_settle({ outcome: "error" }, ctx);
	assert.equal(moved.continue, true);
	assert.equal(moved.entries.at(-1).content, "Auto switched to gpt-6.2-sol");
});
