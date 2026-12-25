import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AssistantMessageEventStream, InMemoryCredentialStore, getCurrentSystemPrompt, getCurrentTools, normalizeContext } from "@earendil-works/pi-ai";
import { createAgentSession, createAgentSessionFromServices, createAgentSessionServices, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";

/** Real Pi sessions, tools and lifecycle; only the provider's replies are scripted. */
export async function piSession(t, script, { sessionManager, resume = false, extensions = [], tools = ["bash"], settings, settingsManager: givenSettings, extensionPath, mode = "rpc" } = {}) {
	const dir = await mkdtemp(join(tmpdir(), "phi-session-runtime-"));
	t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }));
	const settingsManager = givenSettings ?? SettingsManager.inMemory(settings ?? { compaction: { enabled: false }, retry: { enabled: false } });
	const runtime = await ModelRuntime.create({ credentials: new InMemoryCredentialStore(), modelsPath: null, modelsStorePath: join(dir, "models.json"), refreshOnCreate: false });
	await runtime.setRuntimeApiKey("anthropic", "test-only");
	const model = runtime.getModels("anthropic")[0];
	assert.ok(model);
	const sm = sessionManager ?? SessionManager.inMemory(dir);
	const requests = [];
	const events = new EventEmitter();
	runtime.streamSimple = (_model, context, options) => {
		// Match ModelRuntime's public Context -> provider TranscriptContext boundary.
		context = normalizeContext(context);
		const index = requests.length;
		requests.push({ messages: structuredClone(context.messages), systemPrompt: getCurrentSystemPrompt(context.messages), tools: getCurrentTools(context.messages).map((tool) => tool.name) });
		events.emit("changed");
		const stream = new AssistantMessageEventStream();
		(async () => {
			let abort;
			try {
				const aborted = new Promise((_, reject) => {
					abort = () => reject(new Error("aborted"));
					if (options.signal?.aborted) abort();
					else options.signal?.addEventListener("abort", abort, { once: true });
				});
				const reply = await Promise.race([script({ index, context, signal: options.signal, model: _model, options }), aborted]);
				const message = {
					role: "assistant", api: _model.api, provider: _model.provider, model: _model.id,
					content: reply.content, stopReason: reply.stopReason ?? (reply.content.some((part) => part.type === "toolCall") ? "toolUse" : "stop"), timestamp: Date.now(),
					usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
				};
				stream.push({ type: "done", reason: message.stopReason, message });
			} catch (error) {
				const reason = options.signal?.aborted ? "aborted" : "error";
				stream.push({ type: "error", reason, error: { role: "assistant", api: _model.api, provider: _model.provider, model: _model.id, content: [], stopReason: reason, errorMessage: String(error), timestamp: Date.now(), usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } } });
			} finally {
				if (abort) options.signal?.removeEventListener("abort", abort);
				stream.end();
			}
		})();
		return stream;
	};
	const resourceLoaderOptions = { noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true, additionalExtensionPaths: extensionPath ? [extensionPath] : [], extensionFactories: extensions };
	const options = { cwd: dir, agentDir: dir, modelRuntime: runtime, settingsManager };
	const sessionOptions = { sessionManager: sm, tools: tools ?? undefined };
	const create = async () => {
		if (resume) {
			// Register extension models before the SDK resolves the saved selection, as the CLI does.
			const services = await createAgentSessionServices({ ...options, resourceLoaderOptions });
			assert.deepEqual(services.diagnostics.filter(d => d.type === "error"), []);
			return createAgentSessionFromServices({ services, ...sessionOptions });
		}
		const resourceLoader = new DefaultResourceLoader({ ...options, ...resourceLoaderOptions });
		await resourceLoader.reload();
		return createAgentSession({ ...options, ...sessionOptions, resourceLoader, model });
	};
	const { session, extensionsResult } = await create();
	assert.deepEqual(extensionsResult.errors, []);
	const extensionErrors = [];
	let settledCount = 0;
	await session.bindExtensions({ mode, onError: (error) => extensionErrors.push(error) });
	session.subscribe((event) => {
		if (event.type === "agent_settled") settledCount += 1;
		events.emit("changed", event);
	});
	t.after(async () => {
		await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
		await session.abort();
		session.dispose();
	});
	return {
		session, requests, extensionErrors, dir, sm,
		settledCount: () => settledCount,
		async until(predicate) {
			const signal = AbortSignal.any([t.signal, AbortSignal.timeout(10000)]);
			while (!predicate()) await once(events, "changed", { signal });
		},
	};
}

export const say = (text) => ({ content: [{ type: "text", text }] });
export const call = (name, args, id = name) => ({ content: [{ type: "toolCall", id, name, arguments: args }] });
