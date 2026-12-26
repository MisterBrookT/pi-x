// @area models @speed commit
// @passes-on-base it reads the names from provider-ids.ts, so it passes under either set; provider-ids.test.mjs pins the new names
// brook 2026-12-24 (via tools): "Record network failures (dropped connection, timeout, refused) with cause, host, provider and
// whether a proxy was used, as their own log kind in phi.db, separate from account failures. They must never mark an account as
// limited or signed out. Bound the volume: 202 came in one hour on 12-20, so repeats are counted, not one row each. Never log
// URLs with credentials, headers, tokens or bodies."
import "./phi-host.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeClaudeLogin } from "../phi-anthropic/fake-claude-login.mjs";
import { PROVIDERS } from "../../plugins/shared/provider-ids.ts";

const CLAUDE = PROVIDERS.anthropic.current, CODEX = PROVIDERS.codex.current;
const HOME = process.env.PHI_HOME = mkdtempSync(join(tmpdir(), "network-log-"));
for (const k of ["http_proxy", "HTTP_PROXY", "https_proxy", "HTTPS_PROXY", "no_proxy", "NO_PROXY"]) delete process.env[k];
process.env.PHI_AGY = "";
const { networkCause, noteNetworkFailure } = await import("../../plugins/account/network-log.ts");
const { createPhiAnthropicStream } = await import("../../plugins/phi-anthropic/stream.ts");
const { createPhiCodexStream } = await import("../../plugins/phi-codex/index.ts");
const { accountOrder, readEvents } = await import("../../plugins/account/route-log.ts");
const { outcomes } = await import("../../plugins/account/accounts.ts");
const { logClear, logRead, kvSet } = await import("../../plugins/shared/phidb.ts");

const HOUR = 3600_000, T0 = Math.floor(Date.now() / HOUR) * HOUR;
const rows = () => logRead("network-failure").map(r => r.data);
const clear = () => { logClear("network-failure"); logClear("route-event"); kvSet("network-failures-open", {}); };
const failed = (message, code) => new TypeError("fetch failed", { cause: Object.assign(new Error(message), code ? { code } : {}) });
const TLS = "Client network socket disconnected before secure TLS connection was established";
const drop = () => failed(TLS, "ECONNRESET");
const last = async stream => { let l; for await (const e of stream) l = e; return l; };

test("each kind of network failure is named; an HTTP answer or a bad request is not one", () => {
	for (const [e, cause] of [[drop(), "dropped before TLS"], [failed("read ECONNRESET", "ECONNRESET"), "dropped"], [failed("connect ECONNREFUSED 127.0.0.1:7897", "ECONNREFUSED"), "refused"],
		[failed("Connect Timeout Error", "UND_ERR_CONNECT_TIMEOUT"), "timeout"], [new DOMException("The operation was aborted due to timeout", "TimeoutError"), "timeout"],
		[failed("getaddrinfo ENOTFOUND x", "ENOTFOUND"), "name not found"], [failed("Proxy response (502) !== 200 when HTTP Tunneling", "UND_ERR_ABORTED"), "refused by proxy"], [new TypeError("terminated", { cause: Object.assign(new Error("other side closed"), { code: "UND_ERR_SOCKET" }) }), "dropped"],
		[`fetch failed: ${TLS} (ECONNRESET)`, "dropped before TLS"], ["WebSocket closed 1006", "dropped"], ["WebSocket connect timeout after 15000ms", "timeout"], ["Codex SSE response headers timed out after 9ms", "timeout"]])
		assert.equal(networkCause(e)?.cause, cause, String(e.message ?? e));
	for (const e of [new Error("Anthropic API error 502: read ECONNRESET timeout"), new Error("Provider stream ended without a stop reason"), "You have hit your ChatGPT usage limit", "401 Unauthorized", "WebSocket closed 1009 message too big", undefined])
		assert.equal(networkCause(e), undefined, String(e));
});

test("202 repeats in one hour are two rows whose counts add up; the first shows at once", () => {
	clear();
	for (let i = 0; i < 202; i++) noteNetworkFailure(CLAUDE, "https://api.anthropic.com", drop(), T0 + i * 1000);
	assert.deepEqual(rows(), [{ provider: CLAUDE, host: "api.anthropic.com", cause: "dropped before TLS", code: "ECONNRESET", proxy: false, count: 1, last: T0 }]);
	noteNetworkFailure(CLAUDE, "https://api.anthropic.com", drop(), T0 + HOUR);
	assert.deepEqual(rows().map(r => r.count), [1, 201, 1]);
	assert.equal(rows()[1].last, T0 + 201_000);
});

test("only the host is kept, and the proxy is a yes or no that follows no_proxy", t => {
	clear();
	process.env.https_proxy = "http://user:proxysecret@127.0.0.1:7897"; process.env.no_proxy = "localhost,.inner.example";
	t.after(() => { delete process.env.https_proxy; delete process.env.no_proxy; });
	noteNetworkFailure("p", "https://me:urlsecret@api.example.com/v1?key=querysecret", failed("Bearer sk-ant-oat01-tokensecret", "ECONNRESET"));
	noteNetworkFailure("p", "https://a.inner.example/x", drop());
	assert.deepEqual(rows().map(r => [r.host, r.proxy]), [["api.example.com", true], ["a.inner.example", false]]);
	assert.doesNotMatch(JSON.stringify(rows()), /secret|Bearer|user|7897/);
});

const claude = { id: "claude-opus-5-6", provider: CLAUDE, api: "anthropic-messages", baseUrl: "https://claude.invalid", maxTokens: 100, contextWindow: 200000, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } };
const runClaude = (fetch, o = {}) => last(createPhiAnthropicStream()(claude, { messages: [{ role: "user", content: "t" }] }, { sessionId: "s", apiKey: "k", fetch, ...o }));
const accountsAre = list => writeFileSync(join(HOME, "config.json"), JSON.stringify({ accounts: list }));

test("Claude: a dropped request is recorded once and the account stays usable; a cancelled one is not recorded", async () => {
	clear(); accountsAre([{ id: "a", label: "A", configDir: fakeClaudeLogin(HOME) }]);
	const end = await runClaude(async () => { throw drop(); });
	assert.match(end.error.errorMessage, /TLS connection was established \(ECONNRESET\)/);
	assert.deepEqual(rows().map(r => [r.provider, r.host, r.count]), [[CLAUDE, "claude.invalid", 1]]);
	const stop = new AbortController();
	await runClaude(async () => { stop.abort(); throw drop(); }, { signal: stop.signal });
	assert.equal(rows().length, 1);
	assert.deepEqual([readEvents(HOME), outcomes().a], [[], undefined]);
	assert.deepEqual(accountOrder(`${CLAUDE}/claude-opus-5-6`, "claude", "s"), ["a"]);
});

test("Claude: a drop while renewing the login is a network failure, not a refused login", async t => {
	clear();
	const dir = fakeClaudeLogin(HOME, { name: "expiring" });
	writeFileSync(join(dir, ".credentials.json"), JSON.stringify({ claudeAiOauth: { accessToken: "sk-ant-oat01-fake-old", refreshToken: "fake-refresh", expiresAt: Date.now() - 1 } }));
	accountsAre([{ id: "a", label: "A", configDir: dir }]);
	process.env.PHI_CLAUDE_TOKEN_URL = "http://127.0.0.1:1/token";
	t.after(() => { delete process.env.PHI_CLAUDE_TOKEN_URL; });
	const real = globalThis.fetch; globalThis.fetch = async () => { throw drop(); }; t.after(() => { globalThis.fetch = real; });
	const end = await runClaude(async () => assert.fail("nothing is sent"), { apiKey: "sk-ant-oat01-fake-any" });
	assert.match(end.error.errorMessage, /could not reach Anthropic/);
	assert.deepEqual(rows().map(r => [r.host, r.cause]), [["127.0.0.1", "dropped before TLS"]]);
	assert.deepEqual(readEvents(HOME), []);
	assert.deepEqual(accountOrder(`${CLAUDE}/claude-opus-5-6`, "claude", "s"), ["a"]);
});

test("Codex: a dropped request and a drop while renewing are recorded, and the account stays usable", async () => {
	clear();
	const dir = join(HOME, "cx"); mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, "auth.json"), "{}");
	accountsAre([{ id: "x", label: "X", provider: "codex", dir }]);
	const model = { id: "gpt-6-astra", api: "openai-codex-responses", provider: CODEX, baseUrl: "https://codex.invalid" };
	const run = deps => last(createPhiCodexStream(deps)(model, { messages: [] }, { sessionId: "s" }));
	await run({ token: async () => "t", inner: async function* () { yield { type: "error", reason: "error", error: { stopReason: "error", errorMessage: `fetch failed: ${TLS} (ECONNRESET)` } }; } });
	await run({ token: async () => { throw drop(); } });
	assert.deepEqual(rows().map(r => [r.provider, r.host]), [[CODEX, "codex.invalid"], [CODEX, "auth.openai.com"]]);
	assert.deepEqual([readEvents(HOME), outcomes().x], [[], undefined]);
	assert.deepEqual(accountOrder(`${CODEX}/gpt-6-astra`, "codex", "s"), ["x"]);
});
