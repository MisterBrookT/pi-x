// @area models @group commit
// One global Auto route for every session (brook 11-09), now the scoped models with per-session accounts (brook 11-16). Manual picks stay out of it.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { logRead as __lr, logClear as __lc } from "../../plugins/core/pixdb.ts";
import { pixState } from "../helpers/pix-state.mjs";
const routeEvents = h => __lr("route-event", 0, h).map(r => r.data);
process.env.PIX_HOME = mkdtempSync(join(tmpdir(), "route-global-"));
// No scoped list here: the default order, Opus then Sol.
process.env.PI_CODING_AGENT_DIR = mkdtempSync(join(tmpdir(), "route-global-agent-"));
const { DEFAULT_MODELS } = await import("../../plugins/account/route-decide.ts");
const { default: register, evidence, pins } = await import("../../plugins/account/chain.ts");
const [OPUS, SOL] = DEFAULT_MODELS.map(s => s.model);

test("a manual pick: quota, 5xx and timeout errors never switch the model or write the Auto route", async () => {
	const handlers = {}, switches = [];
	register({ on: (n, f) => handlers[n] = f, setModel: async m => switches.push(m) });
	const ctx = { model: { provider: "pix-anthropic", id: "claude-fable-5-2" }, modelRegistry: { find: () => ({}) } };
	for (const errorMessage of ["429 quota exceeded", "500 internal error", "timeout"]) {
		await handlers.before_agent_start({}, ctx);
		handlers.turn_end({ message: { role: "assistant", stopReason: "error", errorMessage }, messageEntryId: "failed" }, ctx);
		assert.equal(await handlers.agent_before_settle({ outcome: "error" }, ctx), undefined);
	}
	assert.deepEqual(switches, []);
	assert.equal((pixState(process.env.PIX_HOME, "route.json") !== undefined), false);
});

test("on Auto, 5xx and timeouts never move the route; only a quota error does", async () => {
	writeFileSync(join(process.env.PIX_HOME, "accounts.json"), JSON.stringify({ accounts: [{ id: "own", label: "own" }, { id: "cx", label: "cx", provider: "codex", dir: process.env.PIX_HOME }] })); writeFileSync(join(process.env.PIX_HOME, "auth.json"), "{}");
	const handlers = {}; let vm;
	register({ on: (n, f) => handlers[n] = f, registerVirtualModel: v => vm = v });
	const ctx = { model: { provider: "pix-auto", id: "auto" }, sessionManager: { getSessionId: () => "s" }, modelRegistry: { find: (provider, id) => ({ provider, id }) } };
	const { routingFor, consumeAttempt, reportFailure } = await import("../../plugins/core/auto-dispatch.ts");
	const turn = async errorMessage => {
		await handlers.before_agent_start({}, ctx);
		const routed = vm.route({}, ctx).model;
		// What the provider does on a real limit: spend the attempt and name the account in the receipt.
		const r = routingFor(routed, "s");
		if (/429/.test(errorMessage) && consumeAttempt(r.token, "own")) reportFailure(r.token, "own", "model");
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
	const now = Date.now(), home = process.env.PIX_HOME;
	writeFileSync(join(home, "accounts.json"), JSON.stringify({ accounts: [{ id: "ok", label: "ok" }, { id: "off", label: "off", disabled: true }, { id: "denied", label: "d" }, { id: "badauth", label: "b" }, { id: "cool", label: "c" }] }));
	writeFileSync(join(home, "accounts-health.json"), JSON.stringify({ denied: { status: 403, reason: "oauth_org_denied", at: now }, badauth: { status: 401, reason: "unauthorized", at: now } }));
	writeFileSync(join(home, "accounts-usage.json"), JSON.stringify({ ok: { left: 50, checkedAt: now, resetsAt: new Date(now + 3600_000).toISOString() }, cool: { left: 90, coolUntil: now + 60_000 } }));
	const e = evidence(now);
	assert.deepEqual(e.filter(a => a.usable).map(a => a.id), ["ok", "badauth", "cool"]);
	assert.equal(e[0].resetAt, Date.parse(new Date(now + 3600_000).toISOString()));
});

test("a pinned account reaches the decision as an input; auto is no pin", () => {
	const home = process.env.PIX_HOME;
	assert.deepEqual(pins(), {});
	writeFileSync(join(home, "claude-route"), "ok\n");
	assert.deepEqual(pins(), { claude: "ok" });
	writeFileSync(join(home, "claude-route"), "auto\n");
	assert.deepEqual(pins(), {});
});

// Audit 11-13, bug 2: a limit on the first account was forgotten when the second account answered, when the final error
// text did not look like a limit, and when a side question (/btw) opened the session's next request first.
test("a reported failure is written at once: kept when the next account answers, on any error text, and across a side question", async () => {
	const home = process.env.PIX_HOME;
	__lc("route-event", home); for (const f of ["route.json", "claude-route", "accounts-health.json", "accounts-usage.json"]) rmSync(join(home, f), { force: true });
	writeFileSync(join(home, "accounts.json"), JSON.stringify({ accounts: [{ id: "a", label: "a" }, { id: "b", label: "b" }, { id: "c", label: "c" }, { id: "cx", label: "cx", provider: "codex", dir: home }] })); writeFileSync(join(home, "auth.json"), "{}");
	const handlers = {}; let vm;
	register({ on: (n, f) => handlers[n] = f, registerVirtualModel: v => vm = v });
	const ctx = { model: { provider: "pix-auto", id: "auto" }, sessionManager: { getSessionId: () => "s2" }, modelRegistry: { find: (provider, id) => ({ provider, id }) } };
	const { routingFor, consumeAttempt, reportFailure } = await import("../../plugins/core/auto-dispatch.ts");
	const { readEvents } = await import("../../plugins/account/route-log.ts");
	const logged = () => readEvents(home).map(e => [e.account, e.kind, e.scope, e.model]);
	await handlers.before_agent_start({}, ctx);
	let r = routingFor(vm.route({}, ctx).model, "s2");
	assert.deepEqual(r.allowedAccountIds, ["a", "b", "c"]);
	consumeAttempt(r.token, "a"); reportFailure(r.token, "a", "model"); reportFailure(r.token, "a", "model");
	assert.deepEqual(logged(), [["a", "limit", "model", OPUS]], "before the request ends, and once");
	handlers.turn_end({ message: { role: "assistant", stopReason: "stop" }, messageEntryId: "ok" }, ctx);
	assert.deepEqual(routingFor(vm.route({}, ctx).model, "s2").allowedAccountIds, ["b", "c"], "the next request does not start on the limited account");
	// The main request is still open when a side question routes; its late report is still kept.
	r = routingFor(vm.route({}, ctx).model, "s2");
	const main = r.token;
	consumeAttempt(main, "b");
	vm.route({}, ctx);
	reportFailure(main, "b", "account");
	assert.deepEqual(logged().at(-1), ["b", "limit", "account", OPUS]);
	// A final error that does not read like a limit (401) still moves on, because an account reported it.
	const routed = vm.route({}, ctx).model; r = routingFor(routed, "s2");
	assert.deepEqual([routed.id, r.allowedAccountIds], ["claude-opus-5-5", ["c"]]);
	consumeAttempt(r.token, "c"); reportFailure(r.token, "c", "account");
	handlers.turn_end({ message: { role: "assistant", stopReason: "error", errorMessage: "401 unauthorized" }, messageEntryId: "e" }, ctx);
	const moved = await handlers.agent_before_settle({ outcome: "error" }, ctx);
	assert.equal(moved.continue, true);
	assert.equal(moved.entries.at(-1).content, "Auto switched to gpt-6.2-sol");
});
