// @area models @speed fast
// One global Auto route for every session (brook 11-09), now walked by the stage rule (brook 11-13). Manual picks stay out of it.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
process.env.PIX_HOME = mkdtempSync(join(tmpdir(), "route-global-"));
const { Coordinator, DEFAULT_POLICY } = await import("../plugins/model-chain/coordinator.ts");
const { default: register, evidence } = await import("../plugins/model-chain/index.ts");
const [FABLE, OPUS] = DEFAULT_POLICY.map(s => s.model);

test("3 sessions share one route: a quota failure moves all of them once, however many report it", () => {
	const options = { home: mkdtempSync(join(tmpdir(), "route-shared-")), find: () => ({}), accounts: () => [{ id: "a", family: "claude", eligible: true }, { id: "cx", family: "codex", eligible: true }] };
	const sessions = [0, 1, 2].map(() => new Coordinator(options));
	const first = sessions[0].select();
	for (const c of sessions) assert.deepEqual(c.select(), first);
	const moved = sessions.map(c => c.fail(first.routeToken, [["a", "model"]]));
	assert.equal(moved[0].modelKey, OPUS);
	for (const m of moved) assert.deepEqual(m, moved[0], "three reports of the same failure are one move");
});

test("a manual pick: quota, 5xx and timeout errors never switch the model or write the Auto route", async () => {
	const handlers = {}, switches = [];
	register({ on: (n, f) => handlers[n] = f, setModel: async m => switches.push(m) });
	const ctx = { model: { provider: "pix-anthropic", id: "claude-fable-5-2" }, modelRegistry: { find: () => ({}) } };
	for (const errorMessage of ["429 quota exceeded", "500 internal error", "timeout"]) {
		await handlers.before_agent_start({}, ctx);
		handlers.turn_end({ message: { role: "assistant", stopReason: "error", errorMessage }, messageEntryId: "failed" }, ctx);
		handlers.agent_end({}, ctx);
		assert.equal(await handlers.agent_before_settle({ outcome: "error" }, ctx), undefined);
	}
	assert.deepEqual(switches, []);
	assert.equal(existsSync(join(process.env.PIX_HOME, "route.json")), false);
});

test("on Auto, 5xx and timeouts never move the route; only a quota error does", async () => {
	writeFileSync(join(process.env.PIX_HOME, "accounts.json"), JSON.stringify({ accounts: [{ id: "own", label: "own" }] }));
	const handlers = {}; let vm;
	register({ on: (n, f) => handlers[n] = f, registerVirtualModel: v => vm = v });
	const ctx = { model: { provider: "pix-auto", id: "auto" }, sessionManager: { getSessionId: () => "s" }, modelRegistry: { find: (provider, id) => ({ provider, id }) } };
	const { routingFor, consumeAttempt, reportFailure } = await import("../plugins/core/auto-dispatch.ts");
	const turn = async errorMessage => {
		await handlers.before_agent_start({}, ctx);
		const routed = vm.route({}, ctx).model;
		// What the provider does on a real limit: spend the attempt and name the account in the receipt.
		const r = routingFor(routed, "s");
		if (/429/.test(errorMessage) && consumeAttempt(r.token, "own")) reportFailure(r.token, "own", "model");
		handlers.turn_end({ message: { role: "assistant", stopReason: "error", errorMessage }, messageEntryId: "failed" }, ctx);
		handlers.agent_end({}, ctx);
		return [`${routed.provider}/${routed.id}`, await handlers.agent_before_settle({ outcome: "error" }, ctx)];
	};
	for (const e of ["500 internal error", "timeout", "connection reset"]) assert.deepEqual(await turn(e), [FABLE, undefined]);
	const [, moved] = await turn("429 rate limit");
	assert.equal(moved.continue, true);
	assert.equal((await turn("503"))[0], OPUS);
});

test("account evidence: disabled, organization-denied and cooling accounts are not eligible; an old 401 alone does not strand an account", () => {
	const now = Date.now(), home = process.env.PIX_HOME;
	writeFileSync(join(home, "accounts.json"), JSON.stringify({ accounts: [{ id: "ok", label: "ok" }, { id: "off", label: "off", disabled: true }, { id: "denied", label: "d" }, { id: "badauth", label: "b" }, { id: "cool", label: "c" }] }));
	writeFileSync(join(home, "accounts-health.json"), JSON.stringify({ denied: { status: 403, reason: "oauth_org_denied", at: now }, badauth: { status: 401, reason: "unauthorized", at: now } }));
	writeFileSync(join(home, "accounts-usage.json"), JSON.stringify({ ok: { left: 50, checkedAt: now, resetsAt: new Date(now + 3600_000).toISOString() }, cool: { left: 90, coolUntil: now + 60_000 } }));
	const e = evidence(now);
	assert.deepEqual(e.filter(a => a.eligible).map(a => a.id), ["ok", "badauth"]);
	assert.equal(e[0].resetAt, Date.parse(new Date(now + 3600_000).toISOString()));
});
