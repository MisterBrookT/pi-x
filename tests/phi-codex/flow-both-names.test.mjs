// @area models @speed pr
// brook 2026-12-25 (provider rename): an old session on phi-codex and a new one on pi-codex both resume on their model, and
// the model list shows each Codex model once. Real Pi runtime, a made-up session file and login.
import "../account/phi-host.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
delete process.env.PI_SUBAGENT_CHILD; delete process.env.PHI_AGENT;
const home = process.env.PHI_HOME = mkdtempSync(join(tmpdir(), "phi-codex-names-")), login = join(home, "codex");
process.env.PI_CODING_AGENT_DIR = mkdtempSync(join(tmpdir(), "phi-codex-names-agent-"));
mkdirSync(login);
const jwt = o => `h.${Buffer.from(JSON.stringify(o)).toString("base64url")}.s`;
writeFileSync(join(login, "auth.json"), JSON.stringify({ auth_mode: "chatgpt", tokens: { access_token: jwt({ exp: 4e9 }), refresh_token: "r", id_token: jwt({ email: "a@example.com" }) } }));
writeFileSync(join(home, "config.json"), JSON.stringify({ accounts: [{ id: "x", label: "x", provider: "codex", dir: login }] }));
const { SessionManager } = await import("@earendil-works/pi-coding-agent");
const { piSession } = await import("../helpers/pi-session.mjs");
const { default: codex, PROVIDER_ID } = await import("../../plugins/phi-codex/index.ts");

for (const provider of ["phi-codex", "pi-codex"]) {
	test(`a session saved on ${provider} resumes on it; the list shows each Codex model once`, { timeout: 30000 }, async t => {
		const dir = mkdtempSync(join(tmpdir(), "phi-codex-names-session-")), id = "gpt-6-astra";
		const saved = SessionManager.create(dir, dir);
		saved.appendModelChange(provider, id);
		saved.appendMessage({ role: "user", content: "hi", timestamp: 1 });
		saved.appendMessage({ role: "assistant", provider, model: id, api: "openai-codex-responses", stopReason: "stop", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, content: [{ type: "text", text: "yo" }], timestamp: 2 });
		const sessionManager = SessionManager.open(saved.getSessionFile(), dir);
		const h = await piSession(t, () => ({ content: [{ type: "text", text: "x" }] }), { resume: true, sessionManager, extensions: [codex] });
		assert.equal(`${h.session.model?.provider}/${h.session.model?.id}`, `${provider}/${id}`);
		const listed = (await h.session.modelRuntime.getAvailable()).filter(m => /^(phi|pi)-codex$/.test(m.provider));
		assert.ok(listed.length > 1); assert.ok(listed.every(m => m.provider === PROVIDER_ID));
	});
}
