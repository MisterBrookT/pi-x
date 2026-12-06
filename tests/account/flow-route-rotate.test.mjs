// @area models @speed commit
// brook 2026-12-06 (handoff "routing + config", approved): the routing rule is one strict config section, `routing` in
// ~/.phi/config.json, defaults in plugins/account/routing-spec.ts, exactly
//   {"provider":{"auto_order":["claude","codex"],"switch_when_locked_out":false},
//    "account":{"keep_while_working":true,"spread_new_session":true,"spread_new_subagent":true,"next_on_limit":true,"skip_below_percent":5}}
// Two layers. Provider: Auto uses auto_order (the first provider with a usable account); a model brook picked locks its
// provider; locked + all its accounts out + switch_when_locked_out false = stop. Account: always the same rules.
// route-decide.ts interprets the spec with no rule hard-coded. One test per key flips it and checks the behavior changes.
// Older rules kept: brook 11-16 sessions spread, a session keeps its account (prompt cache), only the limited one moves;
// brook 11-21 parallel subagents spread across accounts.
import test from "node:test";
import assert from "node:assert/strict";
import { LIVE_MS, decide } from "../../plugins/account/route-decide.ts";
import { ROUTING_DEFAULTS, parseRouting } from "../../plugins/account/routing-spec.ts";
import { ROUTER_V } from "../../plugins/account/route-log.ts";

const MIN = 60_000, NOW = 1000 * MIN;
const OPUS = "phi-anthropic/claude-opus-5-5", SOL = "phi-codex/gpt-6.2-sol";
const M = (...ms) => ms.map(model => ({ model, family: model.startsWith("phi-codex") ? "codex" : "claude" }));
const acct = (id, family = "claude", more = {}) => ({ id, family, usable: true, ...more });
const ACCTS = () => [acct("a"), acct("b"), acct("c"), acct("x", "codex"), acct("y", "codex")];
const ev = (account, model, more = {}) => ({ v: ROUTER_V, at: NOW - MIN, account, model, kind: "limit", scope: "model", until: NOW + 30 * MIN, ...more });
const seat = (session, account, family = "claude", at = NOW - MIN) => ({ session, account, family, at });
const spec = (group, key, value) => ({ ...structuredClone(ROUTING_DEFAULTS), [group]: { ...ROUTING_DEFAULTS[group], [key]: value } });
const run = (session, seats = [], o = {}) => decide(o.models ?? M(OPUS, SOL), o.accounts ?? ACCTS(), o.events ?? [], NOW, seats, session, o.spec ?? ROUTING_DEFAULTS, o.ask ?? {});

test("the defaults are exactly the approved spec", () => {
	assert.deepEqual(ROUTING_DEFAULTS, { provider: { auto_order: ["claude", "codex"], switch_when_locked_out: false },
		account: { keep_while_working: true, spread_new_session: true, spread_new_subagent: true, next_on_limit: true, skip_below_percent: 5 } });
	assert.deepEqual(parseRouting(ROUTING_DEFAULTS), ROUTING_DEFAULTS);
});

test("schema: an unknown, missing or wrong-typed key is refused with the key named", () => {
	const bad = (raw, key) => assert.throws(() => parseRouting(raw), new RegExp(`routing\\.${key.replace(/\./g, "\\.")}`), key);
	bad({ ...ROUTING_DEFAULTS, extra: 1 }, "extra");
	bad({ provider: ROUTING_DEFAULTS.provider }, "account");
	bad(spec("account", "band", 25), "account.band");
	const { next_on_limit: _, ...missing } = ROUTING_DEFAULTS.account;
	bad({ ...ROUTING_DEFAULTS, account: missing }, "account.next_on_limit");
	bad(spec("account", "keep_while_working", "yes"), "account.keep_while_working");
	bad(spec("account", "skip_below_percent", 500), "account.skip_below_percent");
	bad(spec("provider", "auto_order", ["claude", "openrouter"]), "provider.auto_order");
	bad(spec("provider", "auto_order", []), "provider.auto_order");
	assert.throws(() => parseRouting("sticky"), /routing/);
});

test("provider.auto_order: Auto takes the first provider in the order with a usable account", () => {
	assert.equal(run("s").model, OPUS);
	assert.equal(run("s", [], { models: M(SOL, OPUS) }).model, SOL, "codex first when the order says so");
	const out = ["a", "b", "c"].map(id => ev(id, OPUS));
	assert.equal(run("s", [], { events: out }).model, SOL, "claude all out: the next provider");
	assert.equal(run("s", [], { events: [...out, ev("x", SOL), ev("y", SOL)] }), undefined, "nothing usable: undefined");
});

test("provider.switch_when_locked_out: a picked model locks its provider; out + false stops, true moves to the auto order", () => {
	const events = ["a", "b", "c"].map(id => ev(id, OPUS)), locked = { model: OPUS, family: "claude" };
	assert.equal(run("s", [], { ask: { locked } }).model, OPUS, "locked and usable: stays");
	assert.equal(run("s", [], { ask: { locked: { model: SOL, family: "codex" } } }).model, SOL, "a pick beats the auto order");
	assert.equal(run("s", [], { events, ask: { locked } }), undefined, "false: stop, no silent switch");
	assert.equal(run("s", [], { events, ask: { locked }, spec: spec("provider", "switch_when_locked_out", true) }).model, SOL);
});

test("account.keep_while_working: a session keeps its account even when another has fewer sessions; off, it re-spreads", () => {
	const seats = [seat("s1", "a"), seat("s2", "a"), seat("s3", "b")];
	assert.equal(run("s2", seats).account, "a");
	assert.equal(run("s2", seats, { spec: spec("account", "keep_while_working", false) }).account, "c");
});

test("account.spread_new_session: new sessions spread over the fewest-sessions account (ties config order); off, all take the first", () => {
	const go = sp => { const seats = []; for (const s of ["s1", "s2", "s3", "s4"]) seats.push(seat(s, run(s, seats, { spec: sp }).account)); return seats.map(x => x.account); };
	assert.deepEqual(go(ROUTING_DEFAULTS), ["a", "b", "c", "a"]);
	assert.deepEqual(go(spec("account", "spread_new_session", false)), ["a", "a", "a", "a"]);
	const stale = [seat("old1", "a", "claude", NOW - LIVE_MS - MIN), seat("old2", "a", "claude", NOW - LIVE_MS - MIN), seat("s", "b")];
	assert.equal(run("new", stale).account, "a", "closed or stale sessions free their slot");
});

test("account.spread_new_subagent: parallel children spread across accounts; off, a child takes its parent's account", () => {
	const kids = sp => { const seats = [seat("parent", "a")]; for (let k = 1; k <= 3; k++) seats.push(seat(`c${k}`, run(`c${k}`, seats, { spec: sp, ask: { parent: "parent" } }).account)); return seats.slice(1).map(s => s.account); };
	assert.deepEqual(kids(ROUTING_DEFAULTS), ["b", "c", "a"]);
	assert.deepEqual(kids(spec("account", "spread_new_subagent", false)), ["a", "a", "a"]);
	assert.deepEqual(kids(spec("account", "spread_new_session", false)), ["b", "c", "a"], "the subagent key alone decides for children");
});

test("account.next_on_limit: only the session whose account hits a limit moves, to the fewest-sessions account; off, it does not move", () => {
	const seats = [seat("s1", "a"), seat("s2", "b"), seat("s3", "b"), seat("s4", "c")], events = [ev("a", OPUS)];
	assert.equal(run("s1", seats, { events }).account, "c", "c has 1, b has 2");
	assert.equal(run("s2", seats, { events }).account, "b");
	assert.deepEqual(run("s1", seats, { events }).accounts, ["c", "b"], "the try list: the pick, then the next fewest");
	assert.equal(run("s1", seats, { events: [ev("a", OPUS, { kind: "auth", scope: "account" })] }).account, "c", "a login failure moves it too");
	const d = run("s1", seats, { events, spec: spec("account", "next_on_limit", false) });
	assert.equal(d.model, SOL, "its claude account is out and it may not take another: the next provider (Auto)");
});

test("account.skip_below_percent: a new pick skips an account at or below it; a session on it keeps it; all low still picks", () => {
	const accounts = [acct("a", "claude", { left: 5 }), acct("b", "claude", { left: 50 }), acct("x", "codex")];
	const seats = [seat("s1", "a"), seat("s2", "b"), seat("s3", "b")];
	assert.equal(run("new", seats, { accounts }).account, "b", "a has fewest sessions but is near its limit");
	assert.equal(run("new", seats, { accounts, spec: spec("account", "skip_below_percent", 0) }).account, "a");
	assert.equal(run("s1", seats, { accounts }).account, "a", "s1 keeps its cache on a");
	assert.equal(run("new", [], { accounts: [acct("a", "claude", { left: 5 }), acct("b", "claude", { left: 1 })], models: M(OPUS) }).account, "a");
});

test("the same inputs give the same answer; the order of the log and of seats does not matter", () => {
	const seats = [seat("s1", "a"), seat("s2", "b")], events = [ev("c", OPUS), ev("a", OPUS, { at: NOW - 2 * MIN })];
	assert.deepEqual(run("n", seats, { events }), run("n", [...seats].reverse(), { events: [...events].reverse() }));
});
