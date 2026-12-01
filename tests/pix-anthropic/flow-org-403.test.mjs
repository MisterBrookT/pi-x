// @area models @group commit
import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPixAnthropicStream } from "../../plugins/pix-anthropic/stream.ts";
import { claudeKeychainService } from "../../plugins/pix-anthropic/claude-auth.ts";
import { usage, sessionAccounts } from "../../plugins/account/accounts.ts";
import { isOAuthOrganizationDenied } from "../../plugins/core/route-outcome.ts";
import { logRead as __lr, logClear as __lc } from "../../plugins/core/pixdb.ts";
delete process.env.PI_SUBAGENT_PARENT_SESSION; // a subagent caller's parent id would route these requests as that seat (brook 11-20)
const routeEvents = h => __lr("route-event", 0, h).map(r => r.data);

// Only synthetic credentials are used. Each attempt goes through the real transport and profile reader.
const home = mkdtempSync(join(tmpdir(), "pix-org403-"));
process.env.PIX_HOME = home;
process.env.HOME = home;
delete process.env.PIX_CLAUDE_ROUTE;
delete process.env.CLAUDE_CONFIG_DIR;
const profile = join(home, "profile"), own = join(home, ".claude");
for (const dir of [profile, own]) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, ".claude.json"), JSON.stringify({ oauthAccount: { accountUuid: "test" } }));
}
const credential = (dir, token) => writeFileSync(join(dir, ".credentials.json"), JSON.stringify({ claudeAiOauth: { accessToken: token, expiresAt: Date.now() + 3600000 } }));
credential(profile, "sk-ant-oat01-profile");
credential(own, "sk-ant-oat01-own");
if (process.platform === "darwin") {
  const bin = join(home, "security");
  writeFileSync(bin, `#!/bin/sh\ncase "$3" in\n"${claudeKeychainService(profile)}") cat "${join(profile, ".credentials.json")}";;\n"${claudeKeychainService("")}") cat "${join(own, ".credentials.json")}";;\n*) exit 1;;\nesac\n`);
  chmodSync(bin, 0o700);
  process.env.PATH = `${home}:${process.env.PATH}`;
}
const namedAccount = { id: "profile", label: "Profile", configDir: profile };
const ownAccount = { id: "own", label: "Own" };
const model = { id: "claude-opus-5-5", api: "anthropic-messages", provider: "pix-anthropic", baseUrl: "https://example.invalid", maxTokens: 1024, contextWindow: 200000, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } };
const denied = JSON.stringify({ type: "error", error: { type: "permission_error", message: "OAuth authentication is currently not allowed for this organization.", details: { error_code: "oauth_not_allowed_for_organization" } } });
const unrelated = JSON.stringify({ error: { type: "permission_error", message: "Not permitted" } });
const success = () => new Response('event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":1}}\n\nevent: message_stop\ndata: {"type":"message_stop"}\n\n', { status: 200, headers: { "content-type": "text/event-stream" } });
function inventory(accounts) {
  writeFileSync(join(home, "accounts.json"), JSON.stringify({ accounts }));
  // Each inventory fixture is a fresh scenario; organization denials now intentionally survive requests.
  for (const name of ["accounts-usage.json", "session-accounts.json", "accounts-health.json"]) writeFileSync(join(home, name), "{}");
  __lc("route-event", home);
}
async function run(fetch, apiKey = "sk-ant-oat01-own") {
  let last;
  for await (const event of createPixAnthropicStream()(model, { messages: [{ role: "user", content: "hi" }] }, { apiKey, sessionId: "test-session", fetch })) last = event;
  return last;
}

test("the account plugin classifies only the exact organization OAuth denial, not general permission or quota", () => {
  assert.ok(isOAuthOrganizationDenied(403, denied));
  assert.ok(isOAuthOrganizationDenied(403, JSON.stringify({ details: { error_code: "oauth_not_allowed_for_organization" } })));
  assert.equal(isOAuthOrganizationDenied(403, unrelated), false);
  assert.equal(isOAuthOrganizationDenied(401, denied), false);
  assert.equal(isOAuthOrganizationDenied(403, "not JSON"), false);
});

for (const direction of ["profile-to-own", "own-to-profile"]) {
  test(`organization 403 ${direction}: uses the other account's credentials and remembers success`, async () => {
    const forward = direction === "profile-to-own";
    inventory(forward ? [namedAccount, ownAccount] : [ownAccount, namedAccount]);
    const seen = [];
    // Deliberately pass the rejected profile token when it is first: falling back to own must not reuse it.
    const result = await run(async (_url, init) => {
      seen.push(init.headers.Authorization);
      return seen.length === 1 ? new Response(denied, { status: 403 }) : success();
    }, forward ? "sk-ant-oat01-profile" : "sk-ant-oat01-own");
    assert.deepEqual(seen, forward ? ["Bearer sk-ant-oat01-profile", "Bearer sk-ant-oat01-own"] : ["Bearer sk-ant-oat01-own", "Bearer sk-ant-oat01-profile"]);
    assert.equal(result.type, "done");
    assert.equal(sessionAccounts()["test-session"].active, forward ? "own" : "profile");
    assert.equal(Object.values(usage()).some(u => u.coolUntil), false, "org denial must not create quota cooldown");
  });
}

test("both accounts denied: exactly one attempt each, then return the provider error", async () => {
  inventory([namedAccount, ownAccount]);
  const seen = [];
  const result = await run(async (_url, init) => {
    seen.push(init.headers.Authorization);
    return new Response(denied, { status: 403 });
  });
  assert.deepEqual(seen, ["Bearer sk-ant-oat01-profile", "Bearer sk-ant-oat01-own"]);
  assert.equal(result.type, "error");
  assert.match(result.error.errorMessage, /oauth_not_allowed_for_organization/);
});

test("unrelated 403: no rotation", async () => {
  inventory([namedAccount, ownAccount]);
  let requests = 0;
  const result = await run(async () => { requests++; return new Response(unrelated, { status: 403 }); });
  assert.equal(requests, 1);
  assert.equal(result.type, "error");
});

test("a global account pin remains explicit: no silent cross-account fallback", async () => {
  inventory([namedAccount, ownAccount]);
  writeFileSync(join(home, "claude-route"), "profile");
  let requests = 0;
  const result = await run(async () => { requests++; return new Response(denied, { status: 403 }); });
  assert.equal(requests, 1);
  assert.equal(result.type, "error");
  writeFileSync(join(home, "claude-route"), "auto");
});

// Audit 11-13 bug 4: a login that could not be read stopped the whole turn and nothing was learned.
test("a login that cannot be read: the next account answers, and the failure is reported for that account only", async () => {
  const broken = { id: "broken", label: "Broken", configDir: join(home, "claude-broken") };
  mkdirSync(broken.configDir, { recursive: true });
  writeFileSync(join(broken.configDir, ".claude.json"), JSON.stringify({ oauthAccount: { accountUuid: "test" } }));
  if (process.platform !== "darwin") writeFileSync(join(broken.configDir, ".credentials.json"), "not json");
  inventory([broken, ownAccount]);
  const seen = [];
  const result = await run(async (_url, init) => { seen.push(init.headers.Authorization); return success(); });
  assert.deepEqual(seen, ["Bearer sk-ant-oat01-own"]);
  assert.equal(result.type, "done");
  const log = routeEvents(home);
  assert.deepEqual(log.map(e => [e.account, e.kind, e.scope]), [["broken", "auth", "account"]]);
  // The next request does not start on it again.
  seen.length = 0;
  await run(async (_url, init) => { seen.push(init.headers.Authorization); return success(); });
  assert.deepEqual(seen, ["Bearer sk-ant-oat01-own"]);
  assert.equal(routeEvents(home).length, 1, "and it is not read again while the failure lasts");
});

test("every login unreadable: the request fails with the login error, one try per account", async () => {
  const mk = id => { const a = { id, label: id, configDir: join(home, `claude-${id}`) }; mkdirSync(a.configDir, { recursive: true }); writeFileSync(join(a.configDir, ".claude.json"), JSON.stringify({ oauthAccount: { accountUuid: "test" } })); if (process.platform !== "darwin") writeFileSync(join(a.configDir, ".credentials.json"), "not json"); return a; };
  inventory([mk("b1"), mk("b2")]);
  const result = await run(async () => assert.fail("nothing is sent"));
  assert.equal(result.type, "error");
  assert.match(result.error.errorMessage, /credentials/i);
});

// Audit 11-13 bug 2b: a limit on the first account, then success on the second, was forgotten on a picked model too.
test("a picked model: a limit on the first account moves to the next, is logged, and the next request starts on the good one", async () => {
  inventory([namedAccount, ownAccount]);
  const seen = [];
  const fetch = async (_url, init) => { seen.push(init.headers.Authorization); return init.headers.Authorization.endsWith("profile") ? new Response('{"type":"error","error":{"type":"rate_limit_error","message":"limit"}}', { status: 429, headers: { "retry-after": "120" } }) : success(); };
  assert.equal((await run(fetch)).type, "done");
  assert.equal((await run(fetch)).type, "done");
  assert.deepEqual(seen, ["Bearer sk-ant-oat01-profile", "Bearer sk-ant-oat01-own", "Bearer sk-ant-oat01-own"]);
  const [e] = routeEvents(home);
  assert.deepEqual([e.account, e.kind, e.scope, e.model, Math.round((e.until - e.at) / 1000)], ["profile", "limit", "model", "pix-anthropic/claude-opus-5-5", 120]);
  assert.equal(Object.values(usage()).some(u => u.coolUntil), false, "the provider rests no account itself");
});

test("a picked model with every account limited still asks the best one, so the provider's own answer is shown", async () => {
  inventory([namedAccount, ownAccount]);
  let requests = 0;
  const limit = async () => { requests++; return new Response('{"type":"error","error":{"type":"rate_limit_error","message":"limit"}}', { status: 429 }); };
  assert.equal((await run(limit)).type, "error");
  assert.equal(requests, 2, "one try per account");
  const again = await run(limit);
  assert.equal(requests, 3, "then one account per request, never none");
  assert.match(again.error.errorMessage, /429/);
});
