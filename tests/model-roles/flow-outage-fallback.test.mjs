// @area models @speed pr
// The outage of 12-21 01:37-02:40, under the approved direct pin policy (#245): a session pinned by hand to Fable when every
// Claude account is out. The pick is never replaced: Fable fails for real (one request, no alternate model), the failed turn
// says to pick Auto for cross-model fallback, and the same pin and effort are used on the next turn and after a reload.
import "../account/phi-host.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
delete process.env.PI_SUBAGENT_CHILD; delete process.env.PHI_AGENT;
const home = process.env.PHI_HOME = mkdtempSync(join(tmpdir(), "phi-outage-"));
process.env.PI_CODING_AGENT_DIR = mkdtempSync(join(tmpdir(), "phi-outage-agent-"));
writeFileSync(join(home, "config.json"), JSON.stringify({ accounts: [{ id: "own", label: "own" }, { id: "cx", label: "cx", provider: "codex", dir: home }] }));
writeFileSync(join(home, "auth.json"), "{}");
const FABLE = "claude-fable-5-2", SOL = "gpt-6.2-sol";
const HINT = "Selected model unavailable. Pick Auto for cross-model fallback; your current selection was kept.";
const { piSession, say } = await import("../helpers/pi-session.mjs");
const { setRole } = await import("../../plugins/shared/role-models.ts");
const { record } = await import("../../plugins/account/route-log.ts");
const { logClear } = await import("../../plugins/shared/phidb.ts");
const { default: chain } = await import("../../plugins/account/chain.ts");
const { default: modelRoles } = await import("../../plugins/model-roles/index.ts");
const { stopInterval } = await import("../../plugins/shared/timers.ts");

const model = id => ({ id, name: id, reasoning: true, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 200000, maxTokens: 1000 });
const providers = pi => {
	pi.registerProvider("phi-anthropic", { api: "openai-completions", baseUrl: "https://example.invalid", apiKey: "test", models: [model(FABLE)] });
	pi.registerProvider("phi-codex", { api: "openai-completions", baseUrl: "https://example.invalid", apiKey: "test", models: [model(SOL)] });
};

test("pinned to Fable with every Claude account out: Fable fails for real, no other model is asked, the pin and effort stay across turns and reload", { timeout: 30000 }, async t => {
	logClear("route-event", home);
	setRole("plain", [{ provider: "phi-anthropic", id: FABLE }, { provider: "phi-codex", id: SOL }]);
	const asked = [];
	// The provider's account layer when every Claude account is out (plugins/phi-anthropic/stream.ts).
	const h = await piSession(t, ({ model: m }) => {
		asked.push(`${m.provider}/${m.id}`);
		if (m.provider === "phi-anthropic") throw new Error("phi-anthropic: no Claude account ready (see /account)");
		return say("answered on Sol");
	}, { extensions: [providers, chain, pi => { modelRoles(pi, { tickMs: 3_600_000 }); stopInterval("model-roles-apply"); }] });
	const notes = [];
	await h.session.bindExtensions({ mode: "rpc", uiContext: { notify: (m, kind) => notes.push({ m, kind }) } });
	await h.session.setModel(h.session.modelRuntime.getModel("phi-anthropic", FABLE)); // the hand pin
	h.session.setThinkingLevel("high");
	assert.equal(h.session.thinkingLevel, "high", "the pinned model takes the effort");
	record(home, `phi-anthropic/${FABLE}`, "own", { kind: "limit", scope: "account", reset: Date.now() + 3600_000 });
	const pinned = () => `${h.session.model.provider}/${h.session.model.id}`;

	await h.session.prompt("are you there?");
	await h.session.agent.waitForIdle();

	assert.deepEqual(asked, [`phi-anthropic/${FABLE}`], "one failed Fable request and no alternate model request");
	assert.equal(pinned(), `phi-anthropic/${FABLE}`);
	assert.equal(h.session.thinkingLevel, "high");
	const branch = h.sm.getBranch();
	const assistants = branch.filter(e => e.type === "message" && e.message.role === "assistant");
	assert.equal(assistants.length, 1);
	assert.equal(assistants[0].message.stopReason, "error");
	assert.match(assistants[0].message.errorMessage, /no Claude account ready/, "the actual Fable failure is what the turn ends with");
	assert.equal(assistants[0].message.provider, "phi-anthropic");
	assert.deepEqual(branch.filter(e => e.type === "custom_message" && e.customType === "phi-model-chain"), [], "no fallback line: nothing was switched");
	assert.deepEqual(branch.filter(e => e.type === "context_edit"), [], "the failed entry stays; nothing is edited out");
	assert.deepEqual(notes, [{ m: HINT, kind: "warning" }], "an actionable Auto hint, said once");

	await h.session.prompt("and now?");
	await h.session.agent.waitForIdle();
	assert.deepEqual(asked, [`phi-anthropic/${FABLE}`, `phi-anthropic/${FABLE}`], "the next turn asks the same pin again, still never Sol");
	assert.equal(pinned(), `phi-anthropic/${FABLE}`);
	assert.equal(h.session.thinkingLevel, "high");

	await h.session.reload();
	assert.equal(pinned(), `phi-anthropic/${FABLE}`, "reload keeps the pin");
	assert.equal(h.session.thinkingLevel, "high", "reload keeps the effort");
	await h.session.prompt("after reload");
	await h.session.agent.waitForIdle();
	assert.deepEqual(asked, Array(3).fill(`phi-anthropic/${FABLE}`), "after reload still only Fable");
	assert.equal(pinned(), `phi-anthropic/${FABLE}`);
});
