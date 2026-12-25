// @area models @speed commit
// @passes-on-base the refresh-failure test covers existing code (coverage floor); no behavior changed
// phi-codex: several local ChatGPT (Codex CLI) logins routed like Claude's. No real network or real credentials.
import "../account/phi-host.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { logRead as __lr, logClear as __lc } from "../../plugins/shared/phidb.ts";
import { phiState, seed } from "../helpers/phi-state.mjs";
delete process.env.PI_SUBAGENT_PARENT_SESSION; // a subagent caller's parent id would route these requests as that seat (brook 11-20)
const routeEvents = h => __lr("route-event", 0, h).map(r => r.data);
process.env.PHI_HOME = mkdtempSync(join(tmpdir(), "phi-codex-"));
const kit = await import("../../plugins/account/accounts.ts");
const { codexToken } = await import("../../plugins/phi-codex/codex-auth.ts");
const { createPhiCodexStream, isCodexQuota, PROVIDER_ID } = await import("../../plugins/phi-codex/index.ts");
const { pollCodexUsage } = await import("../../plugins/phi-codex/usage.ts");
const registerPhiCodex = (await import("../../plugins/phi-codex/index.ts")).default;

const H = process.env.PHI_HOME;
const jwt = (claims) => `h.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.s`;
const tok = (acct, expSec) => jwt({ exp: expSec, "https://api.openai.com/auth": { chatgpt_account_id: acct } });
function home(id, access, extra = {}) {
  const d = join(H, `codex-${id}`); mkdirSync(d, { recursive: true });
  writeFileSync(join(d, "auth.json"), JSON.stringify({ auth_mode: "chatgpt", OPENAI_API_KEY: null, tokens: { access_token: access, refresh_token: `r-${id}`, account_id: id }, ...extra }), { mode: 0o600 });
  return d;
}
const later = Math.floor(Date.now() / 1000) + 3600;
// Codex order is config routing.account.prefer_first / prefer_last (brook's: crew first, apple last).
const ROUTING = { provider: { switch_when_locked_out: false }, account: { keep_while_working: true, spread_new_session: true, spread_new_subagent: true, next_on_limit: true, skip_below_percent: 5, prefer_first: ["crew"], prefer_last: ["apple"] } };
function inventory(list) { writeFileSync(join(H, "config.json"), JSON.stringify({ accounts: [{ id: "claude-a", label: "A" }, ...list], routing: ROUTING })); }
const reset = () => { __lc("route-event", H); for (const f of ["accounts-usage.json", "session-accounts.json", "accounts-health.json"]) seed(H, f, {}); };

const apple = home("apple", tok("acct-apple", later)), crew = home("crew", tok("acct-crew", later));
inventory([{ id: "apple", label: "apple", provider: "codex", dir: apple }, { id: "crew", label: "crew", provider: "codex", dir: crew }]);

test("Claude and Codex logins never mix; Claude's existing calls are unchanged", () => {
  reset();
  assert.deepEqual(kit.accounts().map(a => a.id), ["claude-a"]);
  assert.deepEqual(kit.accounts("codex").map(a => a.id), ["apple", "crew"]);
  kit.recordAccountUsed("s1", "claude-a"); kit.recordAccountUsed("s1", "apple", "codex");
  assert.equal(kit.lastAccountUsed("s1"), "claude-a"); assert.equal(kit.lastAccountUsed("s1", "codex"), "apple", "separate records per provider");
});

test("usage: the tighter window counts, a reached limit is 0%", () => {
  assert.equal(kit.leftFromCodexUsage({ rate_limit: { primary_window: { used_percent: 30, reset_at: 1 }, secondary_window: { used_percent: 70, reset_at: 2 } } }).left, 30);
  assert.equal(kit.leftFromCodexUsage({ rate_limit: { limit_reached: true, primary_window: { used_percent: 100 } } }).left, 0);
  assert.equal(kit.leftFromCodexUsage({}).left, undefined);
});

test("token: a fresh token is used as is; an expiring one is refreshed once, written back 0600, other fields kept", async () => {
  assert.equal(await codexToken(apple, { fetch: () => assert.fail("no refresh") }), tok("acct-apple", later));
  const old = home("old", tok("acct-old", Math.floor(Date.now() / 1000) + 60), { extra: "kept" });
  let calls = 0;
  const fake = async (url, init) => { calls++; assert.match(String(init.body), /grant_type=refresh_token/); await new Promise(r => setTimeout(r, 20)); return new Response(JSON.stringify({ access_token: tok("acct-old", later), refresh_token: "r2" })); };
  const [a, b] = await Promise.all([codexToken(old, { fetch: fake }), codexToken(old, { fetch: fake })]);
  assert.equal(calls, 1, "concurrent callers share one refresh");
  assert.equal(a, b);
  const saved = JSON.parse(readFileSync(join(old, "auth.json"), "utf8"));
  assert.equal(saved.tokens.refresh_token, "r2"); assert.equal(saved.extra, "kept"); assert.equal(saved.auth_mode, "chatgpt");
  assert.equal(statSync(join(old, "auth.json")).mode & 0o777, 0o600);
});

test("token: an API-key Codex home is refused (no paid fallback)", async () => {
  const k = home("key", tok("x", later), { auth_mode: "apikey" });
  await assert.rejects(codexToken(k), /not a ChatGPT login/);
});

// 2026-12-01 (nightly: account-routing coverage 83.4% < floor 83.5%): every way a refresh can fail names the fix
// (sign in again) and writes nothing back.
test("token refresh failures: no refresh token, a refused refresh, an empty answer; auth.json untouched", async () => {
  const soon = Math.floor(Date.now() / 1000) + 60;
  const noRefresh = home("norefresh", tok("acct-n", soon)), f = join(noRefresh, "auth.json"), j = JSON.parse(readFileSync(f, "utf8"));
  delete j.tokens.refresh_token; writeFileSync(f, JSON.stringify(j));
  await assert.rejects(codexToken(noRefresh, { fetch: () => assert.fail("no request without a refresh token") }), /no refresh token.*codex login --device-auth/);
  const refused = home("refused", tok("acct-r", soon)), before = readFileSync(join(refused, "auth.json"), "utf8");
  await assert.rejects(codexToken(refused, { fetch: async () => new Response("no", { status: 401 }) }), /token refresh failed \(401\).*codex login/);
  await assert.rejects(codexToken(refused, { fetch: async () => new Response("{}") }), /returned no access token/);
  assert.equal(readFileSync(join(refused, "auth.json"), "utf8"), before, "nothing written on a failed refresh");
  assert.equal((await import("../../plugins/phi-codex/codex-auth.ts")).accountIdOf("not-a-jwt"), undefined);
});

const model = { id: "gpt-6-astra", api: "openai-codex-responses", provider: PROVIDER_ID, baseUrl: "https://chatgpt.com/backend-api" };
const msg = (extra) => ({ role: "assistant", content: [], api: model.api, provider: "openai-codex", model: model.id, timestamp: 0, usage: {}, ...extra });
async function* events(list) { for (const e of list) yield e; }
const run = async (deps, options = { sessionId: "S" }) => { const out = []; for await (const e of createPhiCodexStream(deps)(model, { messages: [] }, options)) out.push(e); return out; };

test("stream: a usage limit before any output moves to the next account in the same turn; the winner sticks", async () => {
  // brook 12-20 (#133): Codex tries crew before apple whenever both are usable, whatever their usage says.
  reset(); kit.recordUsage("crew", { left: 90 }); kit.recordUsage("apple", { left: 50 });
  const seen = [];
  const out = await run({ token: async h => h, inner: (_m, _c, o) => {
    seen.push([o.apiKey === crew ? "crew" : "apple", o.maxRetries]);
    return o.apiKey === crew
      ? events([{ type: "error", reason: "error", error: msg({ stopReason: "error", errorMessage: "You have hit your ChatGPT usage limit (prolite plan). Try again in ~3600 min." }) }])
      : events([{ type: "start", partial: msg({}) }, { type: "done", reason: "stop", message: msg({ stopReason: "stop" }) }]);
  } });
  assert.deepEqual(seen, [["crew", 0], ["apple", undefined]], "Pi's retry sleep is skipped while another account remains");
  assert.deepEqual(out.map(e => e.type), ["start", "done"]);
  assert.equal(out[1].message.provider, PROVIDER_ID, "events carry this provider");
  assert.equal(kit.usage().crew.coolUntil, undefined, "the provider rests no account itself");
  assert.deepEqual(routeEvents(H).map(e => [e.account, e.kind, e.scope]), [["crew", "limit", "model"]], "it reports the limit");
  assert.equal(phiState(H, "session-accounts.json")["codex:S"].active, "apple");
});

test("stream: other errors, or errors after output, are passed through without rotating", async () => {
  for (const list of [
    [{ type: "error", reason: "error", error: msg({ stopReason: "error", errorMessage: "400 bad request" }) }],
    [{ type: "start", partial: msg({}) }, { type: "error", reason: "error", error: msg({ stopReason: "error", errorMessage: "usage limit" }) }],
  ]) {
    reset(); kit.recordUsage("apple", { left: 90 }); kit.recordUsage("crew", { left: 50 });
    let calls = 0;
    const out = await run({ token: async h => h, inner: () => { calls++; return events(list); } });
    assert.equal(calls, 1);
    assert.equal(out.at(-1).type, "error");
  }
  assert.equal(isCodexQuota("Rate limit exceeded: rate_limit_exceeded"), true);
  assert.equal(isCodexQuota("401 Unauthorized"), false);
});

test("stream: no ready account gives one clear error", async () => {
  reset(); writeFileSync(join(H, "codex-route"), "auto\n");
  const out = await run({ accounts: () => [], inner: () => assert.fail() });
  assert.equal(out.length, 1); assert.match(out[0].error.errorMessage, /codex login --device-auth/);
});

test("poller records % left per account from wham/usage, sending that account's own id", async () => {
  reset();
  const asked = [];
  await pollCodexUsage(AbortSignal.timeout(5000), { token: async h => h === apple ? tok("acct-apple", later) : tok("acct-crew", later), fetch: async (url, init) => {
    asked.push(init.headers["chatgpt-account-id"]); assert.match(String(url), /wham\/usage$/);
    return new Response(JSON.stringify({ rate_limit: { primary_window: { used_percent: init.headers["chatgpt-account-id"] === "acct-apple" ? 100 : 20 }, limit_reached: init.headers["chatgpt-account-id"] === "acct-apple" } }));
  } });
  assert.deepEqual(asked.sort(), ["acct-apple", "acct-crew"]);
  assert.equal(kit.usage().apple.left, 0); assert.equal(kit.usage().crew.left, 80);
});

// brook 2026-12-25 (milestone 5 rename): "phi-codex registers its provider under BOTH names, same models, same auth and
// stream, so an old session saying phi-codex and a new one saying pi-codex both resolve."
test("registers Pi's Codex models under both provider names; a session saying either name resolves", async () => {
  const regs = new Map(); await registerPhiCodex({ events: {}, registerProvider: c => { regs.set(c.id, c); }, on() {} });
  assert.ok(regs.has(PROVIDER_ID));
  const find = (provider, id) => regs.get(provider)?.getModels().find(m => m.id === id);
  for (const provider of ["phi-codex", "pi-codex"]) {
    // A made-up session's last model, as Pi reads it back on resume.
    const session = { model: { provider, modelId: "gpt-6-astra" } };
    const m = find(session.model.provider, session.model.modelId);
    assert.ok(m, `${provider}/gpt-6-astra resolves`);
    assert.equal(m.provider, provider); assert.equal(m.api, "openai-codex-responses");
    assert.ok(regs.get(provider).getModels().every(x => x.provider === provider));
  }
  const [a, b] = ["phi-codex", "pi-codex"].map(n => regs.get(n));
  assert.equal(a.stream, b.stream, "one stream"); assert.equal(a.auth, b.auth, "one auth");
  assert.deepEqual(a.getModels().map(m => m.id), b.getModels().map(m => m.id), "same models");
});

// brook 2026-12-05: "classifyCodex gets an 'auth' kind (401, token invalidated, expired, refresh failed). On auth before any
// output: mark the account dead (not routable until its login file changes), rotate to the next account; a dead account
// raises one 4u item with its re-login command, cleared when the account works again."
test("stream: a 401 / invalidated token on account 1 moves to account 2, marks 1 dead until its login changes, one alert", async () => {
  reset(); kit.recordUsage("crew", { left: 90 }); kit.recordUsage("apple", { left: 50 });
  const out = await run({ token: async h => h, inner: (_m, _c, o) => o.apiKey === crew
    ? events([{ type: "error", reason: "error", error: msg({ stopReason: "error", errorMessage: "Encountered invalidated oauth token for user, failing request" }) }])
    : events([{ type: "start", partial: msg({}) }, { type: "done", reason: "stop", message: msg({ stopReason: "stop" }) }]) });
  assert.deepEqual(out.map(e => e.type), ["start", "done"]);
  assert.deepEqual(routeEvents(H).map(e => [e.account, e.kind]), [["crew", "auth"]]);
  const a = kit.accounts("codex").find(x => x.id === "crew");
  assert.equal(kit.routable(a), false, "dead until re-login");
  assert.deepEqual(Object.entries(kit.outcomes()).filter(([, v]) => v.reason === "dead").map(([id]) => id), ["crew"], "only the refused account is recorded dead (/account shows it signed out)");
  writeFileSync(join(crew, "auth.json"), readFileSync(join(crew, "auth.json"), "utf8"));
  const { utimesSync } = await import("node:fs"); utimesSync(join(crew, "auth.json"), new Date(), new Date(Date.now() + 5000));
  assert.equal(kit.routable(a), true, "a new login file makes it routable again");
});

test("classifyCodex: 401, invalidated, expired and refresh-failed tokens are auth; a limit stays a limit", async () => {
  const { classifyCodex } = await import("../../plugins/shared/route-outcome.ts");
  for (const m of ["401 Unauthorized", "Encountered invalidated oauth token for user", "Your authentication token has expired", "Codex token refresh failed: invalid_grant"])
    assert.equal(classifyCodex(m).kind, "auth", m);
  assert.equal(classifyCodex("You have hit your ChatGPT usage limit").kind, "limit");
});

