// @area account @speed pr
// brook 12-24 "context becomes 1M again, shorten them to 350k, consistent with all scoped models": the cap used to be
// installed inside our session_start handler, so whatever ran before it (seconds, on a busy Mac) read the real windows.
import "./phi-host.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
delete process.env.PI_SUBAGENT_CHILD;
process.env.PHI_HOME = mkdtempSync(join(tmpdir(), "phi-cap-early-home-"));
const agent = process.env.PI_CODING_AGENT_DIR = mkdtempSync(join(tmpdir(), "phi-cap-early-agent-"));
writeFileSync(join(agent, "settings.json"), "{}");
writeFileSync(join(agent, "context-limit.json"), JSON.stringify({ base: 350_000, overrides: { "fixture-early/own": 300_000 } }));
// Loaded by path, as Pi loads it: the loader hands the plugin the running Pi's own classes. Imported here, the plugin would
// get this repo's copy of Pi while the session runs on the base's, and the cap would sit on the wrong class.
const extensionPath = join(agent, "early.ts");
writeFileSync(extensionPath, `import register from ${JSON.stringify(fileURLToPath(new URL("../../plugins/account/chain.ts", import.meta.url)))};
export default (pi: any) => { (globalThis as any).capEarlyFixture(pi); register(pi); };
`);
const { SessionManager } = await import("@earendil-works/pi-coding-agent");
const { piSession, say } = await import("../helpers/pi-session.mjs");

const provider = "fixture-early";
const model = (id, contextWindow) => ({ id, name: id, reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow, maxTokens: 1000 });
const usage = { input: 1000, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 1010, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };

for (const [name, selection] of [["Auto", ["phi-auto", "auto"]], ["a picked model", [provider, "big"]]])
	test(`a resumed session on ${name} never reports a window over the limit, even to a slow handler that runs first`, { timeout: 60_000 }, async t => {
		const sm = SessionManager.inMemory();
		sm.appendModelChange(...selection);
		sm.appendMessage({ role: "user", content: "earlier", timestamp: 1 });
		sm.appendMessage({ role: "assistant", provider, model: "big", api: "openai-completions", stopReason: "stop", usage, timestamp: 2, content: [{ type: "text", text: "earlier answer" }] });
		const seen = [];
		const read = ctx => {
			const reg = ctx.modelRegistry, windows = list => Object.fromEntries(list.filter(m => m.provider === provider).map(m => [m.id, m.contextWindow]));
			seen.push({ selected: `${ctx.model.provider}/${ctx.model.id}`, own: ctx.model.contextWindow, usage: ctx.getContextUsage()?.contextWindow, find: reg.find(provider, "big").contextWindow, all: windows(reg.getAll()), available: windows(reg.getAvailable()) });
		};
		globalThis.capEarlyFixture = pi => {
			pi.registerProvider(provider, { api: "openai-completions", baseUrl: "https://example.invalid", apiKey: "test", models: [model("big", 1_000_000), model("own", 1_000_000), model("small", 200_000)] });
			pi.on("session_start", async (_e, ctx) => { read(ctx); await sleep(50); read(ctx); });
		};
		const h = await piSession(t, () => say("ok"), { resume: true, sessionManager: sm, extensionPath });
		await h.session.reload();
		read(h.session.extensionRunner.createContext());
		const windows = { big: 350_000, own: 300_000, small: 200_000 };
		assert.equal(seen.length, 5, "start and reload, before and after the slow part, then settled");
		for (const [i, s] of seen.entries()) assert.deepEqual({ i, ...s }, { i, selected: selection.join("/"), own: 350_000, usage: 350_000, find: 350_000, all: windows, available: windows });
		assert.deepEqual(h.extensionErrors, []);
	});
