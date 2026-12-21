// @area models @speed commit
// brook 12-21 (tools): 522 "fetch failed" errors in sessions, 504 of them on phi-anthropic with no reason. undici's
// TypeError("fetch failed") carries the reason in `cause` (ECONNRESET, TLS drop, proxy refusing); phi-anthropic stored
// only `message`. The error the session shows must name the cause, as pi-ai's own providers do.
import "../account/phi-host.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { noClaudeLogin } from "./fake-claude-login.mjs";
import { createPhiAnthropicStream } from "../../plugins/phi-anthropic/stream.ts";
const home = mkdtempSync(join(tmpdir(), "phi-cause-"));
process.env.PHI_HOME = home;
noClaudeLogin(home);
writeFileSync(join(home, "config.json"), JSON.stringify({ accounts: [{ id: "own", label: "brook" }] }));

test("a network failure's cause is in the error message: 'fetch failed: ... (ECONNRESET)'", async () => {
	const stream = createPhiAnthropicStream()({
		id: "claude-opus-5-5", api: "anthropic-messages", provider: "phi-anthropic", reasoning: true,
		baseUrl: "https://example.invalid", maxTokens: 1024, contextWindow: 200000,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	}, { messages: [{ role: "user", content: "hello" }] }, {
		apiKey: "sk-ant-api01-test", fetch: async () => {
			const cause = Object.assign(new Error("Client network socket disconnected before secure TLS connection was established"), { code: "ECONNRESET" });
			throw new TypeError("fetch failed", { cause });
		},
	});
	let last; for await (const e of stream) last = e;
	assert.equal(last.type, "error");
	assert.equal(last.error.errorMessage, "fetch failed: Client network socket disconnected before secure TLS connection was established (ECONNRESET)");
});
