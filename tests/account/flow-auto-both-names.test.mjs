// @area models @speed pr
// @passes-on-base it reads the names from provider-ids.ts, so it passes under either set; provider-ids.test.mjs pins the new names
// brook 2026-12-25 (milestone 5, provider rename): "an old session saying phi-auto/auto and a new one saying pi-auto/auto
// both resume as Auto". Real Pi runtime, resume from a made-up session file: with only one Auto name registered, the other
// session silently falls back to the last real model.
import "./phi-host.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PROVIDERS } from "../../plugins/shared/provider-ids.ts";

const CLAUDE = PROVIDERS.anthropic.current, AUTO = PROVIDERS.auto.current, OTHER_AUTO = PROVIDERS.auto.other;
delete process.env.PI_SUBAGENT_CHILD; delete process.env.PHI_AGENT;
const home = process.env.PHI_HOME = mkdtempSync(join(tmpdir(), "phi-auto-names-"));
process.env.PI_CODING_AGENT_DIR = mkdtempSync(join(tmpdir(), "phi-auto-names-agent-"));
writeFileSync(join(home, "config.json"), JSON.stringify({ accounts: [{ id: "own", label: "own" }] }));
writeFileSync(join(home, "auth.json"), "{}");
const FABLE = "claude-fable-5-2";
const { SessionManager } = await import("@earendil-works/pi-coding-agent");
const { piSession } = await import("../helpers/pi-session.mjs");
const { setRole } = await import("../../plugins/shared/role-models.ts");
const { default: chain } = await import("../../plugins/account/chain.ts");
const { isAuto, modelLabel, AUTO_KEY } = await import("../../plugins/shared/auto-model.ts");

const model = id => ({ id, name: id, reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 200000, maxTokens: 1000 });
const providers = pi => pi.registerProvider(CLAUDE, { api: "openai-completions", baseUrl: "https://example.invalid", apiKey: "test", models: [model(FABLE)] });

for (const provider of [AUTO, OTHER_AUTO]) {
	test(`a session saved on ${provider}/auto resumes as Auto`, { timeout: 30000 }, async t => {
		setRole("plain", [{ provider: CLAUDE, id: FABLE }]);
		const dir = mkdtempSync(join(tmpdir(), "phi-auto-names-session-"));
		const saved = SessionManager.create(dir, dir);
		saved.appendModelChange(CLAUDE, FABLE);
		saved.appendMessage({ role: "user", content: "hi", timestamp: 1 });
		saved.appendModelChange(provider, "auto");
		saved.appendMessage({ role: "assistant", provider: CLAUDE, model: FABLE, api: "openai-completions", stopReason: "stop", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, timestamp: 2, content: [{ type: "text", text: "hello" }] });
		const sm = SessionManager.open(saved.getSessionFile(), dir);
		const h = await piSession(t, () => ({ content: [{ type: "text", text: "x" }] }), { resume: true, sessionManager: sm, extensions: [providers, pi => chain(pi, { followMs: 60_000 })] });
		const m = h.session.model;
		assert.equal(`${m?.provider}/${m?.id}`, `${provider}/auto`, "resumes on Auto, not the last real model");
		assert.ok(isAuto(m));
		assert.deepEqual(h.session.modelRuntime.getModels().filter(isAuto).map(x => x.provider), [provider], "one Auto in the list, the session's own");
	});
}

test("isAuto and the label accept both names", () => {
	for (const p of [AUTO, OTHER_AUTO]) {
		assert.ok(isAuto(`${p}/auto`)); assert.ok(isAuto({ provider: p, id: "auto" }));
		assert.equal(modelLabel({ provider: p, id: "auto" }, { provider: CLAUDE, id: FABLE, name: "Fable" }, "low"), "Auto: Fable, low");
	}
	assert.ok(!isAuto(`${CLAUDE}/auto`)); assert.ok(!isAuto(undefined));
	assert.equal(AUTO_KEY, `${AUTO}/auto`);
});

// 2026-12-26: #87 went live and `pi --list-models` showed Auto twice: it opens no session, so session_start dropped neither name.
test("`pi --list-models` gets one Auto; a session start gets both names to resume on", () => {
	const names = () => { const out = []; chain({ on() {}, registerVirtualModel: m => out.push(m.provider), events: { on() {}, emit() {} } }, { followMs: 60_000 }); return out; };
	assert.deepEqual(names(), [AUTO, OTHER_AUTO]);
	process.argv.push("--list-models");
	try { assert.deepEqual(names(), [AUTO]); } finally { process.argv.pop(); }
});

// 2026-12-26: since #87 `pi --model auto` was refused as ambiguous: Pi picks the model before session_start drops a name.
test("`pi --model auto` gets one Auto; with a provider, or on a later load, both names", () => {
	const STARTED = Symbol.for("pix.providers.started"), was = globalThis[STARTED], argv = process.argv;
	const names = (...args) => { process.argv = ["node", "pi", ...args]; const out = []; chain({ on() {}, registerVirtualModel: m => out.push(m.provider), events: { on() {}, emit() {} } }, { followMs: 60_000 }); return out; };
	try {
		delete globalThis[STARTED];
		assert.deepEqual(names("--model", "auto"), [AUTO]);
		assert.deepEqual(names("--model", `${OTHER_AUTO}/auto`), [AUTO, OTHER_AUTO]);
		globalThis[STARTED] = true;
		assert.deepEqual(names("--model", "auto"), [AUTO, OTHER_AUTO]);
	} finally { process.argv = argv; globalThis[STARTED] = was; }
});
