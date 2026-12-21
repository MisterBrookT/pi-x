// @area models @speed pr
// The outage of 12-21 01:37-02:40: tools was pinned by hand to Fable (phi-model-override on since 12-20 13:32) when every
// Claude account ran out; each message ended in "phi-anthropic: no Claude account ready" and nothing moved it. On a real Pi
// runtime: a session pinned to Fable, every Claude account out, a message arrives -> the reply comes on Sol in the same
// turn, the failed assistant entry is dropped, one line says so, and the pin is kept for the return.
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
const { piSession, say } = await import("../helpers/pi-session.mjs");
const { setRole } = await import("../../plugins/shared/role-models.ts");
const { record } = await import("../../plugins/account/route-log.ts");
const { logClear } = await import("../../plugins/core/phidb.ts");
const { default: chain } = await import("../../plugins/account/chain.ts");
const { default: modelRoles } = await import("../../plugins/model-roles/index.ts");
const { stopInterval } = await import("../../plugins/shared/timers.ts");

const model = id => ({ id, name: id, reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 200000, maxTokens: 1000 });
const providers = pi => {
	pi.registerProvider("phi-anthropic", { api: "openai-completions", baseUrl: "https://example.invalid", apiKey: "test", models: [model(FABLE)] });
	pi.registerProvider("phi-codex", { api: "openai-completions", baseUrl: "https://example.invalid", apiKey: "test", models: [model(SOL)] });
};

test("pinned to Fable with every Claude account out: the message is answered on Sol, the failed entry dropped, the pin kept", { timeout: 30000 }, async t => {
	logClear("route-event", home);
	setRole("plain", [{ provider: "phi-anthropic", id: FABLE }, { provider: "phi-codex", id: SOL }]);
	const asked = [];
	// The provider's account layer when every Claude account is out (plugins/phi-anthropic/stream.ts).
	const h = await piSession(t, ({ model: m }) => {
		asked.push(`${m.provider}/${m.id}`);
		if (m.provider === "phi-anthropic") throw new Error("phi-anthropic: no Claude account ready (see /account)");
		return say("answered on Sol");
	}, { extensions: [providers, chain, pi => { modelRoles(pi, { tickMs: 3_600_000 }); stopInterval("model-roles-apply"); }] });
	await h.session.setModel(h.session.modelRuntime.getModel("phi-anthropic", FABLE)); // the hand pin
	record(home, `phi-anthropic/${FABLE}`, "own", { kind: "limit", scope: "account", reset: Date.now() + 3600_000 });

	await h.session.prompt("are you there?");
	await h.session.agent.waitForIdle();

	assert.deepEqual(asked, [`phi-anthropic/${FABLE}`, `phi-codex/${SOL}`], "one failed Fable request, then Sol in the same turn");
	assert.equal(`${h.session.model.provider}/${h.session.model.id}`, `phi-codex/${SOL}`);
	const branch = h.sm.getBranch();
	const last = branch.filter(e => e.type === "message" && e.message.role === "assistant").at(-1);
	assert.equal(last.message.content[0].text, "answered on Sol");
	const notices = branch.filter(e => e.type === "custom_message" && e.customType === "phi-model-chain").map(e => e.content);
	assert.deepEqual(notices, [`Role fallback: phi-codex/${SOL} (no usable account)`], "said once");
	const dropped = new Set(branch.filter(e => e.type === "context_edit" && e.replacement === null).map(e => e.targetId));
	const errors = branch.filter(e => e.type === "message" && e.message.stopReason === "error");
	assert.equal(errors.length, 1); assert.ok(dropped.has(errors[0].id), "the failed assistant entry is edited out");
	assert.equal(h.sm.buildSessionProjection().entries.flatMap(e => e.messages).filter(m => m.stopReason === "error").length, 0, "the model never sees the error");
	const pin = branch.filter(e => e.type === "custom" && e.customType === "phi-model-override").at(-1);
	assert.deepEqual(pin?.data, { on: true }, "the hand pin is kept, so Fable returns when it is usable again");
});
