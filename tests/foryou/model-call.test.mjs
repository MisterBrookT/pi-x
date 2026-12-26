// @area 4u @speed commit
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { askWithFallback, isQuota, quotaProblem, loginError, roundModelError } from "../../plugins/foryou/model-call.ts";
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
  assert.match(quotaProblem({ model: "openai-codex/gpt-6-luna", since: "t", fallbackOk: true }, FALLBACK_MODEL)[0].text, /^Quota: openai-codex\/gpt-6-luna reached its usage limit; messages are filtered by /);
  assert.match(quotaProblem({ model: "m", since: "t", fallbackOk: false }, FALLBACK_MODEL)[0].text, /not being filtered/);
  assert.deepEqual(quotaProblem(undefined, FALLBACK_MODEL), []);
});

// brook 12-02: "the 4u model step has failed every round since ~18:22 today ... a run of identical errors must raise one
// 4u/health alert, not fail silently for hours."
import { modelErrorStreak } from "../../plugins/foryou/model-call.ts";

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
import { fyDaemon, saying } from "../helpers/fy-daemon.mjs";
import registerPhiCodex from "../../plugins/phi-codex/index.ts";
test("a backlog goes over several rounds in normal-size pieces; one huge chat still goes alone", () => {
  const chat = i => ({ sourceKey: `c${i}`, fresh: "x".repeat(3000) });
  const all = Array.from({ length: 31 }, (_, i) => chat(i));
  const r = takeBudget(all, BATCH_BUDGET);
  assert.ok(r.now.length >= 1 && JSON.stringify(r.now).length <= BATCH_BUDGET + 100);
  assert.equal(r.now.length + r.later.length, 31);
  assert.equal(takeBudget([{ fresh: "x".repeat(50_000) }], BATCH_BUDGET).now.length, 1);
});

test("a chat that did not fit into a round comes in the next one, once", () => {
  const ids = ["one", "two", "three", "four", "five", "six"], s = fyDaemon(ids.map(id => saying(id, `${id}-text `.repeat(150))));
  const seen = [];
  for (let i = 0; i < 6; i++) { const p = s.run(); if (!p) break; seen.push(...ids.filter(id => p.includes(`${id}-text`))); assert.ok(i || seen.length < 6, "the first round leaves some out"); }
  assert.deepEqual(seen, ids);
});

// brook 12-02: the Codex WebSocket stays open 5 min for reuse; it held each `pi -p` child of a 4u round past its time limit.
test("phi-codex closes the kept Codex WebSocket at session shutdown, so a `pi -p` child exits right after answering", async t => {
  const sockets = [], real = globalThis.WebSocket, home = mkdtempSync(join(tmpdir(), "fy-codex-")), before = process.env.CODEX_HOME;
  globalThis.WebSocket = class extends EventTarget {
    readyState = 1; closed = false;
    constructor() { super(); sockets.push(this); queueMicrotask(() => this.dispatchEvent(new Event("open"))); }
    send() { queueMicrotask(() => this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify({ type: "response.completed", response: { id: "r1", status: "completed", output: [], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } }) }))); }
    close() { this.closed = true; this.readyState = 3; }
  };
  t.after(() => { globalThis.WebSocket = real; before === undefined ? delete process.env.CODEX_HOME : (process.env.CODEX_HOME = before); });
  const claims = { exp: Math.floor(Date.now() / 1000) + 3600, "https://api.openai.com/auth": { chatgpt_account_id: "made-up" } };
  writeFileSync(join(home, "auth.json"), JSON.stringify({ auth_mode: "chatgpt", tokens: { access_token: `h.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.s`, refresh_token: "r", account_id: "made-up" } }), { mode: 0o600 });
  process.env.CODEX_HOME = home;
  const handlers = {}; let provider;
  await registerPhiCodex({ on: (e, h) => { (handlers[e] ??= []).push(h); }, registerProvider: p => { provider = p; }, events: { on: () => () => {}, emit() {} } });
  for await (const e of provider.streamSimple(provider.getModels()[0], { messages: [{ role: "user", content: "hi", timestamp: 0 }] }, { sessionId: "s1", apiKey: "x" })) if (e.type === "error") assert.fail(e.error.errorMessage);
  assert.deepEqual(sockets.map(x => x.closed), [false], "kept open for the next turn");
  for (const h of handlers.session_shutdown) await h({}, {});
  assert.deepEqual(sockets.map(x => x.closed), [true]);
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

// tools 2026-12-26: a refused Codex login moved 4u to Claude and only the round's trace said so, as a "usage limit".
test("a refused login that the fallback covers is kept as the model's error, and is not called a usage limit", async () => {
	const refused = "pi exited 1: pi-codex: token refresh failed (401); sign in again", run = async (p, m) => { if (m === "phi-codex/x") throw new Error(refused); return "ok"; };
	const r = await askWithFallback(run, "p", "phi-codex/x", FALLBACK_MODEL);
	assert.equal(loginError(r.quota.error), "login refused, sign in again"); assert.equal(loginError("Codex error: The usage limit has been reached"), undefined);
	const [p] = quotaProblem({ model: "phi-codex/x", since: "s", fallbackOk: true, login: loginError(refused) }, FALLBACK_MODEL);
	assert.match(p.text, /login was refused/); assert.doesNotMatch(p.text, /usage limit/); assert.match(p.text, new RegExp(FALLBACK_MODEL));
});

test("two refusals with different ids are one streak and one alert; a limit or a covered round without one records nothing", async () => {
	const { checkModel } = await import("../../plugins/health/runner.ts"), alerts = new Set(); let streak;
	for (let i = 1; i <= 6; i++) {
		const login = loginError(`pi exited 1: 401 Unauthorized, request id req_${i}${Date.now() + i}`);
		streak = modelErrorStreak(streak, roundModelError(undefined, { model: "phi-codex/x", login })); assert.equal(streak.n, i);
		const { fail } = checkModel(streak); if (fail) alerts.add(fail);
	}
	assert.equal(alerts.size, 1); assert.match([...alerts][0], /phi-codex\/x: login refused/);
	assert.equal(roundModelError("401 Unauthorized req_1", undefined), roundModelError("401 Unauthorized req_2", undefined), "also when the fallback fails too");
	assert.equal(roundModelError("bad reply", { model: "m", login: "x" }), "bad reply", "the round's own error first");
	assert.equal(roundModelError(undefined, { model: "m" }), undefined); assert.equal(roundModelError(undefined, undefined), undefined);
});
