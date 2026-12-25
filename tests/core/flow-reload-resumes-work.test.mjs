// @area job/subagents @speed commit
// brook 11-09: "sometimes the reload could stop working session, so reload should recover the job itself."
// Rule: a forced reload (/rc reload now, reload.afterDeploy "now") of a busy session resumes the interrupted turn,
// and the running background job and async subagent stay tracked, with the job's completion still notifying.
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { once } from "node:events";
import { AssistantMessageEventStream, InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { backgroundState } from "../../plugins/shared/background-state.ts";
import { registerServices } from "../../plugins/remote/session/services.ts";
import registerBackground from "../../plugins/job/index.ts";
import { runReload } from "../../plugins/remote/session/remote-autoreload.ts";

const until = async (what, check, ms = 10000) => { const end = Date.now() + ms; while (!check()) { if (Date.now() > end) throw new Error(`timed out: ${what}`); await new Promise(r => setTimeout(r, 20)); } };

test("forced reload of a busy session resumes the turn and keeps the job and subagent tracked", { timeout: 30000 }, async (t) => {
	const dir = await mkdtemp(join(tmpdir(), "phi-reload-resume-"));
	t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }));
	const server = createServer();
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	t.after(() => { server.closeAllConnections(); server.close(); });
	const request = once(server, "request");
	const command = `${JSON.stringify(process.execPath)} -e "require('node:http').get('http://127.0.0.1:${server.address().port}', r => r.pipe(process.stdout))"`;
	const settingsManager = SettingsManager.inMemory({ compaction: { enabled: false }, retry: { enabled: false } });
	const runtime = await ModelRuntime.create({ credentials: new InMemoryCredentialStore(), modelsPath: null, modelsStorePath: join(dir, "models.json"), refreshOnCreate: false });
	await runtime.setRuntimeApiKey("anthropic", "test-only");
	const model = runtime.getModels("anthropic")[0];
	const contexts = [];
	let enteredBusy; const busyEntered = new Promise(r => { enteredBusy = r; });
	const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
	runtime.streamSimple = (_model, context, options) => {
		const index = contexts.length;
		contexts.push(JSON.stringify(context.messages));
		const stream = new AssistantMessageEventStream();
		(async () => {
			const base = { role: "assistant", api: model.api, provider: model.provider, model: model.id, timestamp: Date.now(), usage };
			if (index === 1) {
				enteredBusy();
				if (!options?.signal?.aborted) await new Promise(r => options?.signal?.addEventListener("abort", r, { once: true }));
				stream.push({ type: "error", reason: "aborted", error: { ...base, content: [], stopReason: "aborted" } });
				stream.end(); return;
			}
			const message = { ...base, content: index === 0
				? [{ type: "toolCall", id: "start-job", name: "job", arguments: { action: "start", command } }]
				: [{ type: "text", text: `reply ${index}` }], stopReason: index === 0 ? "toolUse" : "stop" };
			stream.push({ type: "done", reason: message.stopReason, message });
			stream.end();
		})();
		return stream;
	};
	const loader = new DefaultResourceLoader({ cwd: dir, agentDir: dir, settingsManager, noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true, extensionFactories: [registerServices, registerBackground] });
	await loader.reload();
	const { session } = await createAgentSession({ cwd: dir, agentDir: dir, model, modelRuntime: runtime, resourceLoader: loader, settingsManager, sessionManager: SessionManager.inMemory(dir), tools: ["job"] });
	await session.bindExtensions({ mode: "rpc", shutdownHandler: () => {} });
	t.after(async () => { await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" }); session.dispose(); });
	const sessionId = session.sessionManager.getSessionId();
	const prompting = session.prompt("Run the job and keep working.");
	const [, response] = await request;
	await busyEntered;
	// An async subagent started by this session.
	loader.eventBus.emit("subagent:async-started", { id: "run-1", sessionId, agent: "worker" });
	await runReload({
		isIdle: () => session.isIdle, abort: () => { void session.abort(); }, waitForIdle: () => session.agent.waitForIdle().then(() => session.waitForIdle()),
		reload: () => session.reload(), sessionManager: session.sessionManager, ui: { notify() {} },
	}, true);
	await prompting.catch(() => {});
	await until("the interrupted turn resumes after the reload", () => contexts.length >= 3);
	// brook 11-18: no per-request status line; the shared state (footer, phone) shows what is tracked.
	const bg = backgroundState({ events: loader.eventBus });
	assert.equal(bg.running, 1, "the background job is still tracked");
	assert.equal(bg.subagents, 1, "the async subagent is still tracked");
	response.end("job-result-marker");
	await until("job completion notifies the reloaded session", () => contexts.some(c => c.includes("job-result-marker")));
	await session.agent.waitForIdle();
});
