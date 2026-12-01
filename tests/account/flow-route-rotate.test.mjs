// @area models @group commit
// brook 2026-11-16: "simple, easy to understand, effective". MODEL: the session's scoped models, top to bottom; the
// first one with a usable account (no scoped list: Opus 5.5, then the newest sol). ACCOUNT: each session sticks to one
// account (its prompt cache is per account); a session without one takes the usable account of the model's family with
// the FEWEST live sessions (ties: accounts.json order); only a session whose account hits a limit moves; the phone pin
// overrides. brook 2026-11-21 01:50 (replaces "subagent children use the parent's account"): "parallel subagents spread
// across accounts": a child routes under its OWN session id like any new session. A new pick skips accounts whose known
// % left is at or below NEAR_LIMIT_LEFT unless nothing else is usable; a session already on one keeps it. One pure function decides (plugins/account/route-decide.ts).
import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_MODELS, LIVE_MS, NEAR_LIMIT_LEFT, decide } from "../../plugins/account/route-decide.ts";
import { ROUTER_V } from "../../plugins/account/route-log.ts";

const MIN = 60_000, NOW = 1000 * MIN;
const OPUS = "pix-anthropic/claude-opus-5-5", FABLE = "pix-anthropic/claude-fable-5-2", SOL = "pix-codex/gpt-6.2-sol";
const M = (...ms) => ms.map(model => ({ model, family: model.startsWith("pix-codex") ? "codex" : "claude" }));
const acct = (id, family = "claude", more = {}) => ({ id, family, usable: true, ...more });
const ACCTS = () => [acct("a"), acct("b"), acct("c"), acct("x", "codex"), acct("y", "codex")];
const ev = (account, model, more = {}) => ({ v: ROUTER_V, at: NOW - MIN, account, model, kind: "limit", scope: "model", until: NOW + 30 * MIN, ...more });
const seat = (session, account, family = "claude", at = NOW - MIN) => ({ session, account, family, at });
const run = (session, seats = [], o = {}) => decide(o.models ?? M(OPUS, SOL), o.accounts ?? ACCTS(), o.events ?? [], NOW, seats, session, o.pin);

test("no scoped list: Opus 5.5 then the newest sol (gpt-6.2-sol today), no Fable", () => {
	assert.deepEqual(DEFAULT_MODELS.map(m => m.model), [OPUS, SOL]);
	assert.ok(LIVE_MS >= 5 * MIN);
});

test("4 new sessions in turn spread over 3 accounts 2/1/1, ties by accounts.json order", () => {
	const seats = [];
	for (const s of ["s1", "s2", "s3", "s4"]) seats.push(seat(s, run(s, seats).account));
	assert.deepEqual(seats.map(x => x.account), ["a", "b", "c", "a"]);
});

test("a session keeps its account across requests, even when another account has fewer sessions", () => {
	const seats = [seat("s1", "a"), seat("s2", "a"), seat("s3", "b")];
	assert.equal(run("s2", seats).account, "a");
	assert.equal(run("s2", seats).account, "a");
	assert.equal(run("new", seats).account, "c");
});

test("an account limit moves only the session that hits it, to the fewest-sessions account; others stay", () => {
	const seats = [seat("s1", "a"), seat("s2", "b"), seat("s3", "b"), seat("s4", "c")];
	const events = [ev("a", OPUS)];
	assert.equal(run("s1", seats, { events }).account, "c", "c has 1, b has 2");
	assert.equal(run("s2", seats, { events }).account, "b");
	assert.equal(run("s4", seats, { events }).account, "c");
	assert.deepEqual(run("s1", seats, { events }).accounts, ["c", "b"], "the try list: the pick, then the next fewest");
	assert.equal(run("s1", seats, { events: [ev("a", OPUS, { kind: "auth", scope: "account" })] }).account, "c", "a login failure moves it too");
});

test("closed or stale sessions free their slot", () => {
	const seats = [seat("old1", "a", "claude", NOW - LIVE_MS - MIN), seat("old2", "a", "claude", NOW - LIVE_MS - MIN), seat("s", "b")];
	assert.equal(run("new", seats).account, "a");
});

test("the phone pin overrides: every session of that family uses it; a pinned account that is out skips the family", () => {
	const seats = [seat("s1", "a"), seat("s2", "b")];
	for (const s of ["s1", "s2", "new"]) assert.deepEqual(run(s, seats, { pin: { claude: "c" } }).accounts, ["c"]);
	const d = run("s1", seats, { pin: { claude: "c" }, events: [ev("c", OPUS)] });
	assert.deepEqual([d.model, d.account], [SOL, "x"]);
});

test("model order follows the scoped list", () => {
	assert.equal(run("s", [], { models: M(SOL, OPUS) }).model, SOL);
	assert.equal(run("s", [], { models: M(FABLE, OPUS) }).model, FABLE);
	assert.equal(run("s", [], { models: M(FABLE, OPUS), events: ["a", "b", "c"].map(id => ev(id, FABLE)) }).model, OPUS, "a model limit is per model");
});

test("codex fallback when every claude account is out; nothing usable: undefined", () => {
	const events = ["a", "b", "c"].map(id => ev(id, OPUS));
	const d = run("s", [seat("s", "a")], { events });
	assert.deepEqual([d.model, d.account], [SOL, "x"]);
	assert.equal(run("s", [], { events: [...events, ev("x", SOL), ev("y", SOL)] }), undefined);
	assert.equal(run("s", [], { accounts: [acct("a", "claude", { left: 0 }), acct("b", "claude", { usable: false })] }), undefined);
});

test("6 parallel subagent children of one parent spread over 3 accounts; with the parent 3/2/2", () => {
	const seats = [seat("parent", "a")];
	for (let k = 1; k <= 6; k++) seats.push(seat(`child${k}`, run(`child${k}`, seats).account));
	const n = id => seats.filter(s => s.account === id).length;
	assert.deepEqual(seats.slice(1).map(s => s.account), ["b", "c", "a", "b", "c", "a"]);
	assert.deepEqual([n("a"), n("b"), n("c")], [3, 2, 2]);
});

test("a near-limit account is skipped for new picks but kept by a session already on it; all near-limit still picks", () => {
	const low = NEAR_LIMIT_LEFT, accounts = [acct("a", "claude", { left: low }), acct("b", "claude", { left: 50 }), acct("c", "claude", { left: 50 }), acct("x", "codex")];
	const seats = [seat("s1", "a"), seat("s2", "b"), seat("s3", "b"), seat("s4", "c"), seat("s5", "c")];
	assert.equal(run("new", seats, { accounts }).account, "b", "a has fewest sessions but is near its limit");
	assert.equal(run("s1", seats, { accounts }).account, "a", "s1 keeps its cache on a");
	const allLow = [acct("a", "claude", { left: low }), acct("b", "claude", { left: 1 })];
	assert.equal(run("new", [], { accounts: allLow, models: M(OPUS) }).account, "a");
});

test("the same inputs give the same answer; the order of the log and of seats does not matter", () => {
	const seats = [seat("s1", "a"), seat("s2", "b")], events = [ev("c", OPUS), ev("a", OPUS, { at: NOW - 2 * MIN })];
	assert.deepEqual(run("n", seats, { events }), run("n", [...seats].reverse(), { events: [...events].reverse() }));
});
