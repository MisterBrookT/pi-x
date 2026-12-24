// @area 4u @speed commit
import test from "node:test";
import assert from "node:assert/strict";
import { askWithFallback, isQuota, quotaProblem } from "../../plugins/foryou/model-call.ts";
import { fallbackModel } from "../../plugins/foryou/settings.ts";
const FALLBACK_MODEL = fallbackModel();
import { problemText, trackHealth, healthSummary } from "../../plugins/foryou/proactive.ts";

const quotaErr = "pi exited 1: Codex error: The usage limit has been reached";

test("a quota error on the main model moves the call to the Claude fallback and says so", async () => {
  const calls = [];
  const run = async (p, m) => { calls.push(m); if (m === "openai-codex/gpt-6-luna") throw new Error(quotaErr); return `ok from ${m}`; };
  const r = await askWithFallback(run, "judge", "openai-codex/gpt-6-luna", FALLBACK_MODEL);
  assert.equal(r.out, `ok from ${FALLBACK_MODEL}`);
  assert.deepEqual(calls, ["openai-codex/gpt-6-luna", FALLBACK_MODEL]);
  assert.match(r.quota.error, /usage limit/);
  assert.match(FALLBACK_MODEL, /^phi-anthropic\/claude-haiku/, "fallback is the Claude subscription, not a paid API");
});

test("other errors do not fall back (a bad prompt is not a quota)", async () => {
  const run = async () => { throw new Error("pi exited 1: some parse error"); };
  await assert.rejects(askWithFallback(run, "x", "a/b", FALLBACK_MODEL), /parse error/);
});

test("while cooling down the main model is skipped; healthy main never touches the fallback", async () => {
  const calls = [];
  const run = async (p, m) => { calls.push(m); return "ok"; };
  await askWithFallback(run, "x", "main/m", FALLBACK_MODEL, true);
  await askWithFallback(run, "x", "main/m", FALLBACK_MODEL, false);
  assert.deepEqual(calls, [FALLBACK_MODEL, "main/m"]);
});

test("quota shows as a blocker on 4u, not a vague 'model call failed'", () => {
  assert.ok(isQuota(quotaErr) && !isQuota("pi exited 1"));
  assert.equal(problemText(quotaErr), "model out of quota");
  let h = {}; for (let i = 0; i < 3; i++) h = trackHealth(h, [{ source: "model", error: quotaErr }], [], "2026-11-03T00:00:00Z");
  assert.deepEqual(healthSummary(h).map(p => p.text), ["4u: model out of quota (model)"]);
  assert.match(quotaProblem({ model: "openai-codex/gpt-6-luna", since: "t", fallbackOk: true }, FALLBACK_MODEL)[0].text, /^Quota: openai-codex\/gpt-6-luna reached its usage limit; messages are filtered by phi-anthropic/);
  assert.match(quotaProblem({ model: "m", since: "t", fallbackOk: false }, FALLBACK_MODEL)[0].text, /not being filtered/);
  assert.deepEqual(quotaProblem(undefined, FALLBACK_MODEL), []);
});

// brook 12-02: "the 4u model step has failed every round since ~18:22 today ... a run of identical errors must raise one
// 4u/health alert, not fail silently for hours." Also: the 4u pi child must use the login that refreshes (~/.codex via phi-codex).
import { modelErrorStreak } from "../../plugins/foryou/model-call.ts";
import { configDefaults } from "../../plugins/shared/config.ts";
const MODEL_DEFAULTS = configDefaults().models;

test("the 4u round model role goes through phi-codex, which reads and refreshes the ~/.codex login (not Pi's stale openai-codex copy)", () => {
  assert.equal(MODEL_DEFAULTS["4u-round"].provider, "phi-codex");
});

test("the streak counts one same error in a row; a success or a different error restarts it (health fails at 3)", () => {
  const err = "pi exited 1: Your authentication token has expired.";
  let s;
  for (let i = 0; i < 6; i++) s = modelErrorStreak(s, err);
  assert.deepEqual(s, { error: err, n: 6 });
  assert.equal(modelErrorStreak(s, undefined), undefined);
  assert.deepEqual(modelErrorStreak(modelErrorStreak(undefined, "a"), "b"), { error: "b", n: 1 }, "different errors restart the count");
});

// brook 12-02 (lead): "after an outage, split the backlog into normal-size batches ... keeping the 120 s cap."
import { takeBudget, BATCH_BUDGET } from "../../plugins/foryou/model-call.ts";
import { readFileSync } from "node:fs";
test("a backlog goes over several rounds in normal-size pieces; one huge chat still goes alone", () => {
  const chat = i => ({ sourceKey: `c${i}`, fresh: "x".repeat(3000) });
  const all = Array.from({ length: 31 }, (_, i) => chat(i));
  const r = takeBudget(all, BATCH_BUDGET);
  assert.ok(r.now.length >= 1 && JSON.stringify(r.now).length <= BATCH_BUDGET + 100);
  assert.equal(r.now.length + r.later.length, 31);
  assert.equal(takeBudget([{ fresh: "x".repeat(50_000) }], BATCH_BUDGET).now.length, 1);
  const d = readFileSync(new URL("../../plugins/foryou/daemon.ts", import.meta.url), "utf8");
  assert.match(d, /timeout: 120_000/, "the 120 s cap stays");
  assert.match(d, /!deferred\.has\(m\.key\)/, "deferred chats keep their cursors");
});

test("phi-codex closes the cached Codex WebSocket on shutdown, so a `pi -p` child exits right after answering", () => {
  const src = readFileSync(new URL("../../plugins/phi-codex/index.ts", import.meta.url), "utf8");
  assert.match(src, /session_shutdown[\s\S]{0,200}closeOpenAICodexWebSocketSessions/);
});

// brook 2026-12-05: "askWithFallback: an auth error (or a 'no ChatGPT account ready' error) falls back to the other
// provider like quota does" (all Codex accounts dead -> the Claude fallback carries the round).
test("all Codex accounts dead: an auth or no-account error moves the call to the fallback", async () => {
  for (const err of ["pi exited 1: Encountered invalidated oauth token for user, failing request", "pi exited 1: phi-codex: no ChatGPT account ready. Sign in with: ..."]) {
    const run = async (p, m) => { if (m === "phi-codex/x") throw new Error(err); return `ok ${m}`; };
    const r = await askWithFallback(run, "p", "phi-codex/x", FALLBACK_MODEL);
    assert.equal(r.out, `ok ${FALLBACK_MODEL}`);
  }
});
