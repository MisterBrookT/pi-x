// @area models @speed commit
// Claude sends its thinking as signed blocks with empty text. They were dropped from every later request, so Claude never
// got its earlier thinking back. Rule: a signed block goes back to the model that made it, with or without text; if the
// API refuses it, the request goes out once more without thinking, so a session never gets stuck.
import "../account/phi-host.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeClaudeLogin } from "./fake-claude-login.mjs";
process.env.PHI_HOME = mkdtempSync(join(tmpdir(), "phi-empty-thinking-"));
writeFileSync(join(process.env.PHI_HOME, "config.json"), JSON.stringify({ accounts: [{ id: "own", label: "own", configDir: fakeClaudeLogin(process.env.PHI_HOME) }] }));
const { logRead } = await import("../../plugins/account/store.ts");
const { PROVIDERS } = await import("../../plugins/shared/provider-ids.ts");
const { createPhiAnthropicStream } = await import("../../plugins/phi-anthropic/stream.ts");

const sse = events => events.map(e => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join("");
const OK = sse([
	{ type: "message_start", message: { usage: { input_tokens: 1, output_tokens: 0 } } },
	{ type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "", signature: "" } },
	{ type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "new-sig" } },
	{ type: "content_block_stop", index: 0 },
	{ type: "content_block_start", index: 1, content_block: { type: "text", text: "" } },
	{ type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "hi" } },
	{ type: "content_block_stop", index: 1 },
	{ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 1 } },
	{ type: "message_stop" },
]);
const model = { id: "claude-opus-5-6", name: "o", api: "anthropic-messages", provider: "phi-anthropic", baseUrl: "https://example.invalid", reasoning: true, compat: { forceAdaptiveThinking: true }, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 200000, maxTokens: 1024 };
const user = content => ({ role: "user", content });
const thought = (sig, text = "") => ({ type: "thinking", thinking: text, thinkingSignature: sig });
const say = text => ({ type: "text", text });
const answer = (content, more = {}) => ({ role: "assistant", content, api: "anthropic-messages", provider: "phi-anthropic", model: model.id, stopReason: "stop", usage: {}, ...more });
const refuse = msg => new Response(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: msg } }), { status: 400 });

async function run(messages, { answers = [], ...options } = {}) {
	const bodies = [];
	const fetch = async (_u, init) => { bodies.push(JSON.parse(init.body)); return answers[bodies.length - 1]?.() ?? new Response(OK, { status: 200, headers: { "content-type": "text/event-stream" } }); };
	let last;
	for await (const e of createPhiAnthropicStream()(model, { systemPrompt: "sys", messages, tools: [] }, { apiKey: "sk-ant-oat01-test", reasoning: "high", fetch, ...options })) last = e;
	return { bodies, last };
}
const blocks = body => body.messages.filter(m => m.role === "assistant").map(m => m.content.map(b => b.type === "thinking" ? `thinking:${b.thinking}:${b.signature}` : b.type));

test("a signed block with empty text goes back, also under the other login name and with thinking off", async () => {
	const history = [user("a"), answer([thought("sig-1"), say("x")]), user("b"), answer([thought("sig-2"), say("y")], { provider: "pi-anthropic" }), user("c")];
	const want = [["thinking::sig-1", "text"], ["thinking::sig-2", "text"]];
	assert.deepEqual(blocks((await run(history)).bodies[0]), want);
	const off = (await run(history, { reasoning: undefined })).bodies[0];
	assert.equal(off.thinking, undefined);
	assert.deepEqual(blocks(off), want);
});

test("a new answer's empty block is kept with its signature and goes back on the next turn", async () => {
	const first = await run([user("a")]);
	assert.equal(first.last.type, "done");
	const next = await run([user("a"), first.last.message, user("b")]);
	assert.deepEqual(blocks(next.bodies[0]), [["thinking::new-sig", "text"]]);
});

test("thinking stays before its tool call, and each call keeps its result", async () => {
	const call = { type: "toolCall", id: "t1", name: "read", arguments: { path: "x" } };
	const { bodies } = await run([user("a"), answer([thought("sig-1"), call], { stopReason: "toolUse" }), { role: "toolResult", toolCallId: "t1", toolName: "read", content: [say("ok")], isError: false }]);
	assert.deepEqual(blocks(bodies[0]), [["thinking::sig-1", "tool_use"]]);
	assert.equal(bodies[0].messages.at(-1).content[0].tool_use_id, "t1");
});

test("never sent: another model's or Codex's signature, an unsigned empty block, a cut-off answer", async () => {
	const { bodies } = await run([
		user("a"), answer([thought("old"), say("x")], { model: "claude-opus-5-5" }),
		user("b"), answer([thought("rs_1"), say("y")], { api: "openai-codex-responses", provider: "phi-codex", model: "gpt-6.2-sol" }),
		user("c"), answer([thought(undefined), thought(" "), say("z")]),
		user("d"), answer([thought("part"), say("cut")], { stopReason: "aborted" }),
		user("e"), answer([thought("part"), say("cut")], { stopReason: "error" }),
		user("f"), answer([thought("mine"), say("w")]), user("g"),
	]);
	assert.deepEqual(blocks(bodies[0]), [["text"], ["text"], ["text"], ["thinking::mine", "text"]]);
});

test("a cache breakpoint never lands on a thinking block", async () => {
	const { bodies } = await run([user("a"), answer([say("x"), thought("sig-1")]), user([say("[ACTIVE BACKGROUND WORK]\nShell 1: running")])]);
	const marked = bodies[0].messages.flatMap(m => m.content).filter(b => b.cache_control);
	assert.deepEqual(marked.map(b => b.type), ["text"]);
	assert.equal(marked[0].text, "x");
});

test("a 400 about thinking: one more try without any thinking block, and the answer arrives", async () => {
	const call = { type: "toolCall", id: "t1", name: "read", arguments: {} };
	const history = [user("a"), answer([thought("bad"), say("x")]), user("b"), answer([thought("only")]), user("c"), answer([thought("bad", "text"), call], { stopReason: "toolUse" }), { role: "toolResult", toolCallId: "t1", toolName: "read", content: [say("ok")], isError: false }];
	const { bodies, last } = await run(history, { sessionId: "s1", answers: [() => refuse("messages.1.content.0: Invalid `signature` in `thinking` block")] });
	assert.equal(bodies.length, 2);
	assert.deepEqual(logRead("thinking-retry").map(r => r.data), [{ model: `${PROVIDERS.anthropic.current}/claude-opus-5-6`, account: "own", session: "s1", status: 200 }]);
	assert.deepEqual(blocks(bodies[1]), [["text"], ["tool_use"]]);
	assert.deepEqual(bodies[1].thinking, bodies[0].thinking);
	assert.equal(last.type, "done");
});

test("no second try: another 400, a history without thinking, or a second refusal", async () => {
	const history = [user("a"), answer([thought("bad"), say("x")]), user("b")];
	const bad = () => refuse("messages.1.content.0: Invalid `signature` in `thinking` block");
	assert.equal((await run(history, { answers: [() => refuse("prompt is too long")] })).bodies.length, 1);
	assert.equal((await run([user("a")], { answers: [() => refuse("thinking is not supported")] })).bodies.length, 1);
	const twice = await run(history, { answers: [bad, bad, bad] });
	assert.equal(twice.bodies.length, 2);
	assert.deepEqual(logRead("thinking-retry").map(r => r.data.status), [200, 400]);
	assert.equal(twice.last.type, "error");
});
