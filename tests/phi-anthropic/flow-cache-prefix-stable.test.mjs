// @area models @speed commit @mac
// @passes-on-base dropped the removed account pin env; behavior unchanged
// brook 11-09: "why this fixes so long time? check if cache is still bad." While a background job ran, every call read only
// the ~12K system prompt from cache and re-wrote the whole conversation: the [ACTIVE BACKGROUND WORK] status the context
// hook appends to each request carried the last cache breakpoint, and the next request replaced it, so no earlier cache
// entry was a prefix. Rule: the per-request tail never carries a breakpoint; each request's cached prefix (everything up
// to and including its last breakpoint) is a prefix of the next request.
import "../account/phi-host.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeClaudeLogin } from "./fake-claude-login.mjs";
process.env.PHI_HOME = mkdtempSync(join(tmpdir(), "phi-cache-prefix-"));
writeFileSync(join(process.env.PHI_HOME, "config.json"), JSON.stringify({ accounts: [{ id: "own", label: "brook", configDir: fakeClaudeLogin(process.env.PHI_HOME) }] }));
const { createPhiAnthropicStream } = await import("../../plugins/phi-anthropic/stream.ts");
const { setFastModeEnabled } = await import("../../plugins/shared/fast-mode.ts");

const SSE = [
  `event: message_start\ndata: ${JSON.stringify({ type: "message_start", message: { usage: { input_tokens: 1, output_tokens: 0 } } })}\n\n`,
  `event: message_delta\ndata: ${JSON.stringify({ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 1 } })}\n\n`,
  `event: message_stop\ndata: ${JSON.stringify({ type: "message_stop" })}\n\n`,
].join("");
const model = { id: "claude-opus-4-8", name: "o", api: "anthropic-messages", provider: "phi-anthropic", baseUrl: "https://example.invalid", reasoning: true, input: ["text"], cost: { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 }, contextWindow: 1_000_000, maxTokens: 128_000, compat: { forceAdaptiveThinking: true } };
const status = n => ({ role: "user", content: [{ type: "text", text: `[ACTIVE BACKGROUND WORK]\nShell 1: running, check ${n}\nCompletion notifies automatically; use status for details.` }] });

/** The messages up to and including the last cache breakpoint, with the breakpoint marks removed (what the cache keys on). */
function cachedPrefix(messages) {
  let at = -1, blk = -1;
  messages.forEach((m, i) => Array.isArray(m.content) && m.content.forEach((b, k) => { if (b.cache_control) { at = i; blk = k; } }));
  if (at < 0) return undefined;
  const strip = v => JSON.parse(JSON.stringify(v, (k, x) => k === "cache_control" ? undefined : x));
  const out = strip(messages.slice(0, at + 1));
  out[at].content = out[at].content.slice(0, blk + 1);
  return out;
}
const norm = m => ({ role: m.role, content: (typeof m.content === "string" ? [{ type: "text", text: m.content }] : m.content).map(b => JSON.parse(JSON.stringify(b, (k, x) => k === "cache_control" ? undefined : x))) });

test("a background status tail never moves the cache: each request's cached prefix is a prefix of the next (3 requests)", async () => {
  setFastModeEnabled(false);
  const bodies = [];
  const fetch = async (_u, init) => { bodies.push(JSON.parse(init.body)); return new Response(SSE, { status: 200, headers: { "content-type": "text/event-stream" } }); };
  const transcript = [{ role: "user", content: "do the work" }];
  for (let n = 1; n <= 3; n++) {
    // Each request: the kept transcript, then the fresh status the context hook appends.
    for await (const _ of createPhiAnthropicStream()(model, { systemPrompt: "sys", messages: [...transcript, status(n)], tools: [] }, { apiKey: "sk-ant-oat01-test", fetch })) {}
    transcript.push({ role: "assistant", content: [{ type: "text", text: `step ${n}` }], api: "anthropic-messages", provider: "phi-anthropic", model: model.id, stopReason: "stop", usage: {} });
    transcript.push({ role: "user", content: `next ${n}` });
  }
  assert.equal(bodies.length, 3);
  for (const b of bodies) {
    const last = b.messages.at(-1).content;
    assert.ok(Array.isArray(last) && !last.some(x => x.cache_control), "the status tail carries no breakpoint");
    assert.ok(cachedPrefix(b.messages), "a breakpoint on the real transcript");
  }
  for (let i = 1; i < 3; i++) {
    const prev = cachedPrefix(bodies[i - 1].messages), next = bodies[i].messages.map(norm);
    const head = next.slice(0, prev.length);
    head[prev.length - 1] = { ...head[prev.length - 1], content: head[prev.length - 1].content.slice(0, prev.at(-1).content.length) };
    assert.deepEqual(head, prev.map(norm), `request ${i + 1} starts with request ${i}'s cached prefix`);
  }
});
