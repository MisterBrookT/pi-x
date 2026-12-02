// @area 4u @speed commit
import test from "node:test";
import assert from "node:assert/strict";
import { askWithFallback, isQuota, quotaProblem, FALLBACK_MODEL } from "../../plugins/foryou/model-call.ts";
import { problemText, trackHealth, healthSummary } from "../../plugins/foryou/proactive.ts";

const quotaErr = "pi exited 1: Codex error: The usage limit has been reached";

test("a quota error on the main model moves the call to the Claude fallback and says so", async () => {
  const calls = [];
  const run = async (p, m) => { calls.push(m); if (m === "openai-codex/gpt-6-luna") throw new Error(quotaErr); return `ok from ${m}`; };
  const r = await askWithFallback(run, "judge", "openai-codex/gpt-6-luna", FALLBACK_MODEL);
  assert.equal(r.out, `ok from ${FALLBACK_MODEL}`);
  assert.deepEqual(calls, ["openai-codex/gpt-6-luna", FALLBACK_MODEL]);
  assert.match(r.quota.error, /usage limit/);
  assert.match(FALLBACK_MODEL, /^pix-anthropic\/claude-haiku/, "fallback is the Claude subscription, not a paid API");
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
  assert.match(quotaProblem({ model: "openai-codex/gpt-6-luna", since: "t", fallbackOk: true })[0].text, /^Quota: openai-codex\/gpt-6-luna reached its usage limit; messages are filtered by pix-anthropic/);
  assert.match(quotaProblem({ model: "m", since: "t", fallbackOk: false })[0].text, /not being filtered/);
  assert.deepEqual(quotaProblem(undefined), []);
});
