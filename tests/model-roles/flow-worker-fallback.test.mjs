// @area models @speed pr
// #175: a worker follows worker = Opus -> Sol. With Claude unavailable, one failed request is dropped and the same
// message continues on Sol with one normal role-fallback notice.
import "../account/phi-host.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
delete process.env.PI_SUBAGENT_CHILD; delete process.env.PHI_AGENT;
const home = process.env.PHI_HOME = mkdtempSync(join(tmpdir(), "phi-worker-fallback-"));
process.env.PI_CODING_AGENT_DIR = mkdtempSync(join(tmpdir(), "phi-worker-agent-"));
writeFileSync(join(home, "config.json"), JSON.stringify({ accounts: [{ id: "own", label: "own" }, { id: "cx", label: "cx", provider: "codex", dir: home }] }));
writeFileSync(join(home, "auth.json"), "{}");
const OPUS = "claude-opus-5-5", SOL = "gpt-6.2-sol";
const { piSession, say } = await import("../helpers/pi-session.mjs");
const { record } = await import("../../plugins/account/route-log.ts");
const { logClear } = await import("../../plugins/shared/phidb.ts");
const { default: chain } = await import("../../plugins/account/chain.ts");
const { default: roles } = await import("../../plugins/model-roles/index.ts");
const { withRoleApply } = await import("../../plugins/shared/role-models.ts");
const { stopInterval } = await import("../../plugins/shared/timers.ts");
const model = id => ({ id, name: id, reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 200000, maxTokens: 1000 });
const providers = pi => {
	pi.registerProvider("phi-anthropic", { api: "openai-completions", baseUrl: "https://example.invalid", apiKey: "test", models: [model(OPUS)] });
	pi.registerProvider("phi-codex", { api: "openai-completions", baseUrl: "https://example.invalid", apiKey: "test", models: [model(SOL)] });
	pi.on("session_start", () => pi.appendEntry("phi-agent", { role: "worker" }));
};

test("worker with Claude unavailable falls from Opus to Sol in the same turn", { timeout: 30000 }, async t => {
	logClear("route-event", home);
	writeFileSync(join(home, "models.yaml"), `worker:\n  - phi-anthropic/${OPUS}\n  - phi-codex/${SOL}\n`);
	const asked = [];
	const h = await piSession(t, ({ model: m }) => {
		asked.push(`${m.provider}/${m.id}`);
		if (m.provider === "phi-anthropic") {
			record(home, `phi-anthropic/${OPUS}`, "own", { kind: "limit", scope: "account", reset: Date.now() + 3600_000 });
			throw new Error("phi-anthropic: no Claude account ready (see /account)");
		}
		return say("worker answer on Sol");
	}, { extensions: [providers, chain, pi => { roles(pi, { tickMs: 3_600_000 }); stopInterval("model-roles-apply"); }] });
	await withRoleApply(() => h.session.setModel(h.session.modelRuntime.getModel("phi-anthropic", OPUS)));
	await h.session.prompt("work");
	await h.session.agent.waitForIdle();
	assert.deepEqual(asked, [`phi-anthropic/${OPUS}`, `phi-codex/${SOL}`]);
	assert.equal(`${h.session.model.provider}/${h.session.model.id}`, `phi-codex/${SOL}`);
	const branch = h.sm.getBranch();
	const notices = branch.filter(e => e.type === "custom_message" && e.customType === "phi-model-chain").map(e => e.content);
	assert.deepEqual(notices, [`Role switched to worker: phi-codex/${SOL}`]);
	const errors = branch.filter(e => e.type === "message" && e.message.stopReason === "error");
	assert.equal(errors.length, 1);
	const edits = branch.filter(e => e.type === "context_edit" && e.replacement === null).map(e => e.targetId);
	assert.ok(edits.includes(errors[0].id), "failed assistant entry is dropped");
	assert.equal(h.sm.buildSessionProjection().entries.flatMap(e => e.messages).filter(m => m.stopReason === "error").length, 0);
});
