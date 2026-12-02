// @area models @speed commit
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { noClaudeLogin } from "./fake-claude-login.mjs";
import { createJiti } from "jiti";
import { createPixAnthropicStream } from "../../plugins/pix-anthropic/stream.ts";
import { logRead as __lr, logClear as __lc } from "../../plugins/core/pixdb.ts";
const routeEvents = h => __lr("route-event", 0, h).map(r => r.data);
const jiti = createJiti(import.meta.url);
const home = mkdtempSync(join(tmpdir(), "pixh-"));
process.env.PIX_HOME = home;
noClaudeLogin(home);
delete process.env.PIX_CLAUDE_ROUTE;
const k = await jiti.import("../../plugins/account/accounts.ts");
const { decide } = await import("../../plugins/account/route-decide.ts");
const { evidence, pins, readEvents } = await import("../../plugins/account/route-log.ts");
// The accounts a picked Claude model would try, in order: the one decision, with plugins/account's data.
const ids = (model = "m") => decide([{ model, family: "claude" }], evidence(), readEvents(home), Date.now(), [], "s", pins())?.accounts ?? [];

const prof = join(home, "claude-mbench");
writeFileSync(join(home, "accounts.json"), JSON.stringify({ accounts: [{ id: "mbench", label: "mbench", configDir: prof }, { id: "own", label: "brook" }] }));

test("a profile joins once its login exists", () => {
	assert.deepEqual(ids(), ["own"]);
	mkdirSync(prof); writeFileSync(join(prof, ".claude.json"), JSON.stringify({ oauthAccount: { accountUuid: "test" } }));
	assert.deepEqual(ids().sort(), ["mbench", "own"]);
});

test("pinning tries one account only", () => {
	k.setChoice("own"); assert.deepEqual(ids(), ["own"]);
	k.setChoice("mbench"); assert.deepEqual(ids(), ["mbench"]);
	k.setChoice("auto");
});

test("exhausted pinned account explains auto recovery without retrying another account", async () => {
	k.setChoice("own");
	let calls = 0;
	const stream = createPixAnthropicStream()({
		id: "claude-opus-4-8", api: "anthropic-messages", provider: "pix-anthropic",
		baseUrl: "https://example.invalid", maxTokens: 1024, contextWindow: 200000,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	}, { messages: [{ role: "user", content: "hello" }] }, {
		apiKey: "sk-ant-api01-test", fetch: async () => {
			calls++;
			return new Response('{"error":{"type":"rate_limit_error"}}', { status: 429 });
		},
	});
	let last;
	for await (const event of stream) last = event;
	assert.equal(calls, 1);
	assert.equal(last.type, "error");
	assert.match(last.error.errorMessage, /account own is pinned; use claude-route auto/);
	k.setChoice("auto");
});

test("% left is the tighter of the 5-hour and weekly windows", () => {
	const u = k.leftFromUsage({ five_hour: { utilization: 63, resets_at: "a" }, seven_day: { utilization: 99, resets_at: "b" }, extra: null });
	assert.deepEqual(u, { left: 1, resetsAt: "b", fiveHourLeft: 37, fiveHourResetsAt: "a", sevenDayLeft: 1, sevenDayResetsAt: "b" }); // brook 11-27: per window too, for /account
});


// brook 11-12: after adding Fable 5.2 and bumping the Claude Code version, a quota error must still move to the next account.
test("Fable 5.2: quota on the current account moves the same request to the next account, and is logged", async () => {
	k.setChoice("auto");
	k.recordUsage("mbench", { left: 60 }); k.recordUsage("own", { left: 60 });
	__lc("route-event", home);
	const [first, second] = ids();
	const bodies = [];
	const sse = [
		{ type: "message_start", message: { usage: { input_tokens: 1, output_tokens: 0 } } },
		{ type: "content_block_start", index: 0, content_block: { type: "text" } },
		{ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "ok" } },
		{ type: "content_block_stop", index: 0 },
		{ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 1 } },
		{ type: "message_stop" },
	].map(e => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join("");
	const stream = createPixAnthropicStream()({
		id: "claude-fable-5-2", api: "anthropic-messages", provider: "pix-anthropic", reasoning: true,
		baseUrl: "https://example.invalid", maxTokens: 1024, contextWindow: 200000,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, compat: { forceAdaptiveThinking: true },
	}, { messages: [{ role: "user", content: "hello" }] }, {
		apiKey: "sk-ant-api01-test", reasoning: "low", fetch: async (_url, init) => {
			bodies.push(JSON.parse(init.body));
			if (bodies.length === 1) return new Response('{"error":{"type":"rate_limit_error"}}', { status: 429 });
			return new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } });
		},
	});
	let last; for await (const event of stream) last = event;
	assert.equal(last.type, "done", JSON.stringify(last));
	assert.equal(bodies.length, 2, "one retry, on the next account");
	assert.deepEqual(bodies[1], bodies[0], "the same request is re-sent");
	assert.equal(bodies[0].model, "claude-fable-5-2");
	assert.equal(bodies[0].thinking.block_binding.prefix_mismatch_behavior, "drop_block");
	const log = routeEvents(home);
	assert.deepEqual(log.map(e => [e.account, e.kind]), [[first, "limit"]], "the limit is on record for the account that gave it");
	assert.equal(ids(log[0].model)[0], second, "the next request starts on the account that answered");
});
