// @area models @speed pr
// @passes-on-base it reads the names from provider-ids.ts, so it passes under either set; provider-ids.test.mjs pins the new names
// brook 2026-12-25 (provider rename): an old session on phi-codex and a new one on pi-codex both resume on their model, and
// the model list shows each Codex model once. Real Pi runtime, a made-up session file and login.
import "../account/phi-host.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PROVIDERS } from "../../plugins/shared/provider-ids.ts";

const CODEX = PROVIDERS.codex.current, OTHER_CODEX = PROVIDERS.codex.other;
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

for (const provider of [CODEX, OTHER_CODEX]) {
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

test("a start with a bare --model has one Codex provider until the session starts; any other start and a reload have both", async () => {
	const STARTED = Symbol.for("pix.providers.started"), argv = process.argv, was = globalThis[STARTED];
	const load = async args => {
		process.argv = ["node", "pi", ...args];
		const ids = [], on = [];
		await codex({ registerProvider: p => ids.push(p.id), on: (e, f) => e === "session_start" && on.push(f), registerTool() {}, registerCommand() {}, events: { on() {}, emit() {} } });
		return { ids, start: () => on.forEach(f => f({}, {})) };
	};
	try {
		for (const args of [[], ["-c"], ["--model", `${OTHER_CODEX}/gpt-6-astra`], ["--provider", OTHER_CODEX, "--model", "gpt-6-astra"]]) {
			delete globalThis[STARTED];
			assert.deepEqual((await load(args)).ids, [CODEX, OTHER_CODEX], args.join(" "));
		}
		delete globalThis[STARTED];
		const first = await load(["--model", "gpt-6-astra"]);
		assert.deepEqual(first.ids, [CODEX]);
		first.start(); first.start();
		assert.deepEqual(first.ids, [CODEX, OTHER_CODEX], "the other name comes once, after the pick");
		assert.deepEqual((await load(["--model", "gpt-6-astra"])).ids, [CODEX, OTHER_CODEX], "a reload in the same process");
	} finally { process.argv = argv; globalThis[STARTED] = was; }
});
