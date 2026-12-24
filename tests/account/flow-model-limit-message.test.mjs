// @area models @speed commit
// brook 2026-12-24 (via tools): "When only one model family (such as Fable) is at its limit on an account, say so and name the
// models that still work, instead of saying the account is out until its reset ... First check whether routing itself also
// blocks the other models on that account". On 12-23, 53 errors said nftgo-3 was out until 28 Dec over a Fable-only limit.
import "./phi-host.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const HOME = process.env.PHI_HOME = mkdtempSync(join(tmpdir(), "model-limit-"));
const AGENT = process.env.PI_CODING_AGENT_DIR = mkdtempSync(join(tmpdir(), "model-limit-agent-"));
process.env.PHI_AGY = "";
writeFileSync(join(AGENT, "settings.json"), "{}");
writeFileSync(join(HOME, "config.json"), JSON.stringify({ accounts: [{ id: "one", label: "One" }] }));
const { setAutoList } = await import("../helpers/auto-list.mjs");
const { default: register } = await import("../../plugins/account/chain.ts");
const { accountOrder, reportAnswer } = await import("../../plugins/account/route-log.ts");
const { logClear } = await import("../../plugins/shared/phidb.ts");
const { limited } = await import("../../plugins/account/chain.ts");
const { isRetryableAssistantError } = await import("@earendil-works/pi-ai/compat");

const FABLE = "phi-anthropic/claude-fable-5-2", ids = ["claude-fable-5-2", "claude-fable-5", "claude-opus-5-5", "claude-opus-5-6", "claude-haiku-4-5"];
const catalog = [...ids.map(id => ({ provider: "phi-anthropic", id })), { provider: "phi-codex", id: "gpt-6.2-sol" }];
const reset = Date.now() + 4 * 86400_000;
const hit = (scope, model = FABLE) => reportAnswer(model, "claude", "s", "one", { kind: "limit", scope, reset }, { status: 429 });
/** What Auto says when a role that lists only Fable is routed. */
async function stop() {
	setAutoList([FABLE]);
	let vm; register({ on() {}, registerVirtualModel: v => vm = v });
	const registry = { getAvailable: () => catalog, getAll: () => catalog, find: (p, id) => catalog.find(m => m.provider === p && m.id === id) };
	try { await vm.route({}, { model: { provider: "phi-auto", id: "auto" }, sessionManager: { getSessionId: () => "s" }, modelRegistry: registry }); }
	catch (e) { return e.message; }
	return assert.fail("Auto did not stop");
}

test("routing: a Fable-only limit leaves the account's other models usable", () => {
	logClear("route-event"); hit("model");
	assert.deepEqual(accountOrder(FABLE, "claude", "s"), []);
	assert.deepEqual(accountOrder("phi-anthropic/claude-opus-5-6", "claude", "s"), ["one"]);
});

test("the stop says Fable is at its limit and names the newest model of each family that still works", async () => {
	logClear("route-event"); hit("model");
	const said = await stop();
	assert.match(said, /^Auto stopped: /);
	assert.match(said, /^one: Fable limit, may reset .+; still works: claude-opus-5-6, claude-haiku-4-5$/m);
	assert.doesNotMatch(said, /one: out|no provider has a usable account/);
	assert.equal(limited(said), false);
	assert.equal(isRetryableAssistantError({ role: "assistant", stopReason: "error", errorMessage: said }), false, "Pi does not retry the stop");
});

test("a second limited model is named too and is not in the working list", async () => {
	logClear("route-event"); hit("model"); hit("model", "phi-anthropic/claude-opus-5-6");
	assert.match(await stop(), /^one: Fable limit, may reset .+; Opus limit, may reset .+; still works: claude-haiku-4-5$/m);
});

test("a whole-account limit still says the account is out", async () => {
	logClear("route-event"); hit("model"); hit("account");
	const said = await stop();
	assert.match(said, /no provider has a usable account/);
	assert.match(said, /^one: out, may reset /m);
	assert.doesNotMatch(said, /still works/);
});
