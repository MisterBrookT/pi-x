// @area models @speed commit
// tools 2026-12-25: flow-wire covers a phi session; this is the other real setup. Plain Pi, the login in Pi's own account list,
// no phi part bound. A phi config.json naming another login is there too: the request must carry plain Pi's login, not that one.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const home = mkdtempSync(join(tmpdir(), "wire-plain-")), agent = join(home, "agent"), phi = join(home, "phi");
process.env.HOME = home; process.env.PI_CODING_AGENT_DIR = agent; process.env.PHI_HOME = phi; process.env.PHI_AGY = "";
const { fakeClaudeLogin } = await import("./fake-claude-login.mjs");
const { accountHost } = await import("../../plugins/account/store.ts");
const { createPhiAnthropicStream } = await import("../../plugins/phi-anthropic/stream.ts");
const PLAIN = "sk-ant-oat01-fake-plain-pi", PHI = "sk-ant-oat01-fake-phi";
const list = (dir, id, token) => {
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, "config.json"), JSON.stringify({ accounts: [{ id, label: id, configDir: fakeClaudeLogin(dir, { name: id, token }) }] }));
};
list(phi, "phi-login", PHI);
list(join(agent, "extensions", "account"), "plain-login", PLAIN); // last: its `security` stub is first on PATH

const SSE = [
	{ type: "message_start", message: { usage: { input_tokens: 1, output_tokens: 0 } } },
	{ type: "content_block_start", index: 0, content_block: { type: "text" } },
	{ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "hi" } },
	{ type: "content_block_stop", index: 0 },
	{ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 1 } },
	{ type: "message_stop" },
].map(e => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join("");

test("plain Pi: a request goes out on the login in Pi's own account list", async t => {
	assert.deepEqual(Object.keys(accountHost()), [], "no phi part is bound");
	const sent = [];
	const server = http.createServer((req, res) => {
		req.resume(); req.on("end", () => { sent.push(req.headers.authorization); res.writeHead(200, { "Content-Type": "text/event-stream" }); res.end(SSE); });
	});
	await new Promise(r => server.listen(0, "127.0.0.1", r));
	t.after(() => server.close());
	const model = { id: "claude-opus-5-5", name: "Opus", api: "anthropic-messages", provider: "phi-anthropic", baseUrl: `http://127.0.0.1:${server.address().port}`, reasoning: false, input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 200000, maxTokens: 1000, compat: {} };
	let last;
	for await (const e of createPhiAnthropicStream()(model, { messages: [{ role: "user", content: "hi" }] }, { apiKey: "sk-ant-oat01-fake-caller" })) last = e;
	assert.equal(last.type, "done", JSON.stringify(last)?.slice(0, 500));
	assert.deepEqual(sent, [`Bearer ${PLAIN}`]);
});
