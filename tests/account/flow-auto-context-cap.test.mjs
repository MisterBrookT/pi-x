// @area account @speed pr
import assert from "node:assert/strict";
import test from "node:test";
import { filterModelScope, modelScope, resolvePluginScope } from "../../plugins/shared/model-scope.ts";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { roleList } from "../../plugins/shared/role-models.ts";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { piSession, say } from "../helpers/pi-session.mjs";
import { installContextCap, refresh } from "../../plugins/account/context-cap.ts";

const provider = "fixture-window", auto = "fixture-auto", previous = "old-response", target = "new-registered-id";
const model = (id, contextWindow) => ({ id, name: id, reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow, maxTokens: 1000 });
const replyUsage = { input: 310_000, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 310_010, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };

test("resumed Auto compacts a historical 1M model before dispatch to a 272k model", { timeout: 20_000 }, async t => {
	const sm = SessionManager.inMemory();
	sm.appendModelChange(auto, "auto");
	sm.appendMessage({ role: "user", content: "old conversation", timestamp: 1 });
	sm.appendMessage({ role: "assistant", provider, model: previous, api: "openai-completions", stopReason: "stop", usage: replyUsage, timestamp: 2, content: [{ type: "text", text: "historical response" }] });
	let bound;
	const extension = pi => {
		pi.registerProvider(provider, { api: "openai-completions", baseUrl: "https://example.invalid", apiKey: "test", models: [model(previous, 1_000_000), model(target, 272_000)] });
		pi.registerVirtualModel({ provider: auto, id: "auto", name: "Auto", contextWindow: 350_000, route: (_request, ctx) => ({ model: ctx.modelRegistry.find(provider, target), thinkingLevel: "off" }) });
		pi.on("session_start", (_e, ctx) => { bound = ctx; assert.ok(installContextCap(ctx.modelRegistry)); refresh(ctx.model, ctx.modelRegistry); });
	};
	let compacted = false, dispatches = 0;
	const h = await piSession(t, ({ model: m, context }) => {
		const projected = JSON.stringify(context.messages);
		if (projected.includes("<conversation>")) return say("fixture compaction summary");
		dispatches++;
		assert.ok(compacted, "normal dispatch follows the compaction event");
		assert.equal(m.id, target);
		assert.equal(m.contextWindow, 272_000);
		assert.match(projected, /fixture compaction summary/);
		assert.doesNotMatch(projected, /old conversation/);
		return say("finished");
	}, { resume: true, sessionManager: sm, extensions: [extension, pi => pi.on("session_compact", () => { compacted = true; })], settings: { compaction: { enabled: true, reserveTokens: 16_384, keepRecentTokens: 8 }, retry: { enabled: false } } });
	assert.equal(h.session.model.provider, auto);
	assert.equal(bound.getContextUsage().contextWindow, 350_000);
	const settings = join(process.env.PI_CODING_AGENT_DIR, "settings.json");
	writeFileSync(settings, JSON.stringify({ enabledModels: [`${provider}/${target}:high`] }));
	writeFileSync(join(process.env.PHI_HOME, "models.yaml"), `plain:\n  - ${provider}/${target}:low\nworker:\n  - ${provider}/${target}:high\n`);
	const scope = modelScope(settings, []);
	const resolved = await resolvePluginScope(scope, h.session.modelRuntime);
	assert.deepEqual(filterModelScope(bound.modelRegistry.getAvailable(), scope, resolved.scopedModels).map(m => m.id), [target]);
	assert.equal(resolved.scopedModels[0].thinkingLevel, "high");
	assert.deepEqual(roleList("plain"), [{ provider, id: target, thinking: "low" }]);
	assert.deepEqual(roleList("worker"), [{ provider, id: target, thinking: "high" }]);
	await h.session.prompt("continue");
	assert.ok(compacted, "compact before physical request");
	assert.equal(dispatches, 1);
	const last = h.session.agent.state.messages.findLast(m => m.role === "assistant");
	assert.equal(last?.stopReason, "stop");
	assert.equal(last?.provider, provider);
	assert.equal(last?.model, target);
	assert.match(JSON.stringify(last?.content), /finished/);
	assert.equal(h.session.model.provider, auto);
	assert.equal(bound.getContextUsage().contextWindow, 272_000);
});
