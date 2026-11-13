// @area models @speed fast
// brook 11-13: "robust but elastic, we can easily change the rule". Fable 2 accounts, Opus 3, gpt-6.1-sol 2, then a visible stop.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Coordinator, DEFAULT_POLICY, EXHAUSTED, WAIT } from "../plugins/model-chain/coordinator.ts";

const [FABLE, OPUS, SOL] = DEFAULT_POLICY.map(s => s.model);
const setup = (ids = { claude: ["a", "b", "c"], codex: ["x", "y"] }) => {
	const home = mkdtempSync(join(tmpdir(), "routing-policy-"));
	const clock = { now: 1000 };
	const evidence = [...ids.claude.map(id => ({ id, family: "claude", eligible: true })), ...ids.codex.map(id => ({ id, family: "codex", eligible: true }))];
	const options = { home, now: () => clock.now, accounts: () => evidence, find: () => ({}) };
	const acct = id => evidence.find(a => a.id === id);
	return { home, clock, evidence, acct, options, c: new Coordinator(options), state: () => JSON.parse(readFileSync(join(home, "route.json"), "utf8")) };
};

test("the default rule is Fable 2, Opus 3, Sol 2; a model missing from the registry fails before anything is written", () => {
	assert.deepEqual(DEFAULT_POLICY.map(s => [s.model, s.budget]), [["pix-anthropic/claude-fable-5-2", 2], ["pix-anthropic/claude-opus-5-5", 3], ["pix-codex/gpt-6.1-sol", 2]]);
	const { options, home } = setup();
	assert.throws(() => new Coordinator({ ...options, find: (p, id) => id === "gpt-6.1-sol" ? undefined : {} }).select(), /Auto model unavailable: pix-codex\/gpt-6.1-sol/);
	for (const policy of [[], [{ model: "x", family: "claude", budget: 1 }], [{ model: "a/b", family: "claude", budget: 0 }], [{ model: "a/b", family: "other", budget: 1 }], [{ model: "a/b", family: "claude", budget: 1 }, { model: "a/b", family: "claude", budget: 1 }]])
		assert.throws(() => new Coordinator({ ...options, policy }).select(), /Invalid routing policy/);
	assert.equal(existsSync(join(home, "route.json")), false, "no route written");
});

test("the walk: 2 accounts on Fable, the same accounts again on Opus (3), 2 on Sol, then a stop that stays", () => {
	const { c } = setup();
	let r = c.select();
	assert.deepEqual([r.modelKey, r.allowedAccountIds, r.maxAttempts], [FABLE, ["a", "b"], 2]);
	r = c.fail(r.routeToken, [["a", "model"]]);
	assert.deepEqual([r.modelKey, r.allowedAccountIds], [FABLE, ["b"]], "one account of the budget left; c is not a third Fable try");
	r = c.fail(r.routeToken, [["b", "model"]]);
	assert.deepEqual([r.modelKey, [...r.allowedAccountIds].sort()], [OPUS, ["a", "b", "c"]], "a Fable limit does not close the account for Opus");
	r = c.fail(r.routeToken, [["a", "account"], ["b", "model"]]);
	assert.deepEqual([r.modelKey, r.allowedAccountIds], [OPUS, ["c"]]);
	assert.equal(c.fail(r.routeToken).routeToken, r.routeToken, "an empty receipt records nothing (11-13: the router's own refusal was booked as two Fable limits)");
	r = c.fail(r.routeToken, [["c", "model"]]);
	assert.deepEqual([r.modelKey, r.allowedAccountIds], [SOL, ["x", "y"]]);
	assert.throws(() => c.fail(r.routeToken, [["x", "model"], ["y", "model"]]), new RegExp(EXHAUSTED.slice(0, 20)));
	assert.throws(() => c.select(), new RegExp(EXHAUSTED.slice(0, 20)), "no silent further model");
});

test("an account-wide failure, 0% left, a disabled or cooling account is out for both Claude stages", () => {
	const { c, acct } = setup();
	acct("a").left = 0; acct("b").eligible = false;
	let r = c.select();
	assert.deepEqual([r.modelKey, r.allowedAccountIds], [FABLE, ["c"]], "the search is over all accounts, not only the first");
	r = c.fail(r.routeToken, [["c", "account"]]);
	assert.equal(r.modelKey, SOL, "Opus has no account left, so it is skipped");
});

test("a receipt can only name accounts that were offered; a stale token changes nothing", () => {
	const { c, options } = setup();
	const first = c.select();
	const next = c.fail(first.routeToken, [["a", "model"], ["c", "account"], ["nope", "account"]]);
	assert.deepEqual(next.allowedAccountIds, ["b"], "c was not offered, so it is not marked");
	const other = new Coordinator(options);
	assert.equal(other.fail(first.routeToken, [["b", "model"]]).routeToken, next.routeToken, "the old token is a no-op");
	assert.deepEqual(other.select(), next, "another session and a reload see the same route");
});

test("recovery needs a usage reading after the reset time: no clock-only recovery, no early recovery, no bouncing", () => {
	const { c, acct, clock } = setup({ claude: ["a"], codex: ["x"] });
	const MIN = 60_000, t0 = clock.now = 10 * MIN, reset = acct("a").resetAt = t0 + 30 * MIN;
	let r = c.fail(c.select().routeToken, [["a", "model"]]);
	assert.equal(r.modelKey, OPUS);
	Object.assign(acct("a"), { left: 80, checkedAt: t0 + 5 * MIN }); clock.now = t0 + 6 * MIN;
	assert.equal(c.select().modelKey, OPUS, "a good reading before the reset proves nothing");
	clock.now = reset + MIN;
	assert.equal(c.select().modelKey, OPUS, "the reset time passing alone moves nothing");
	acct("a").checkedAt = reset + 2 * MIN; clock.now = reset + 3 * MIN;
	r = c.select();
	assert.equal(r.modelKey, FABLE, "a reading after the reset that shows quota recovers");
	assert.equal(c.select().routeToken, r.routeToken, "once");
	acct("a").resetAt = undefined;
	r = c.fail(r.routeToken, [["a", "model"]]);
	assert.equal(c.select().modelKey, OPUS, "the same old reading does not bring it back");
	clock.now += WAIT.maxMs + MIN;
	assert.equal(c.select().modelKey, OPUS, "with no reset time known the wait is bounded, and still needs a reading");
	acct("a").checkedAt = clock.now; clock.now += MIN;
	assert.equal(c.select().modelKey, FABLE);
});

test("an account that was at 0% when the route went down brings the route back up with a newer reading only", () => {
	const { c, acct, clock } = setup({ claude: ["a"], codex: ["x"] });
	Object.assign(acct("a"), { left: 0, checkedAt: 500 });
	assert.equal(c.select().modelKey, SOL);
	Object.assign(acct("a"), { left: 60, checkedAt: 900 });
	assert.equal(c.select().modelKey, SOL, "a reading older than the move is stale");
	acct("a").checkedAt = 1500; clock.now = 1600;
	assert.equal(c.select().modelKey, FABLE);
});

test("a route file in the old shape is replaced without stranding a Claude account that has quota", () => {
	const { c, home, acct, state } = setup();
	writeFileSync(join(home, "route.json"), JSON.stringify({ provider: "pix-codex", model: "gpt-6.1-sol", account: null, since: 1, reason: "quota: c exhausted" }));
	acct("a").left = 0; acct("c").left = 0; Object.assign(acct("b"), { left: 95, checkedAt: 1 });
	assert.deepEqual([c.select().modelKey, c.select().allowedAccountIds], [FABLE, ["b"]]);
	assert.deepEqual([state().provider, state().model, state().account], ["pix-anthropic", "claude-fable-5-2", "b"], "old readers still get a valid route, now naming the account");
});

test("changing the rule keeps account failures and picks the stage again", () => {
	const { c, options } = setup();
	let r = c.fail(c.select().routeToken, [["a", "account"], ["b", "model"]]);
	assert.equal(r.modelKey, OPUS);
	const policy = [{ model: "pix-codex/gpt-6.1-sol", family: "codex", budget: 1 }, { model: OPUS, family: "claude", budget: 2 }];
	r = new Coordinator({ ...options, policy }).select();
	assert.deepEqual([r.modelKey, r.allowedAccountIds, r.maxAttempts], [SOL, ["x"], 1]);
	r = new Coordinator({ ...options, policy }).fail(r.routeToken, [["x", "model"]]);
	assert.deepEqual([r.modelKey, r.allowedAccountIds], [OPUS, ["b", "c"]], "a stays out: its failure was account-wide");
});

test("the lock: a dead process's lock and an old lock are taken over; a live one makes the request fail, not hang", () => {
	const { c, home } = setup();
	const lock = join(home, "route.json.lock");
	writeFileSync(lock, "999999999");
	assert.equal(c.select().modelKey, FABLE, "dead pid");
	writeFileSync(lock, String(process.pid)); utimesSync(lock, new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));
	assert.equal(c.select().modelKey, FABLE, "older than any transaction");
	writeFileSync(lock, String(process.pid));
	assert.throws(() => c.select(), /busy/);
	assert.equal(existsSync(lock), true, "a live lock is never removed");
});

// brook 11-13 "one switch, everything switch": route.json names model AND account; accountkit follows it.
test("two sessions see the same model and account; one session's real 429 moves both on their next request", () => {
	const { options, acct, state } = setup();
	Object.assign(acct("a"), { left: 60 }); Object.assign(acct("b"), { left: 90 }); Object.assign(acct("c"), { left: 40 });
	const [one, two] = [new Coordinator(options), new Coordinator(options)];
	const r = one.select();
	assert.deepEqual([r.modelKey, r.allowedAccountIds[0], state().account], [FABLE, "b", "b"], "the highest band leads");
	assert.deepEqual(two.select(), r);
	one.fail(r.routeToken, [["b", "model"]]);
	const after = two.select();
	assert.deepEqual([after.modelKey, after.allowedAccountIds[0], state().account], [FABLE, "a", "a"]);
	assert.deepEqual(one.select(), after);
});

test("no oscillation: the account moves only for a strictly higher band, and readings jittering inside a band change nothing", () => {
	const { c, acct, state } = setup({ claude: ["a", "b"], codex: ["x"] });
	Object.assign(acct("a"), { left: 60 }); Object.assign(acct("b"), { left: 55 });
	c.select(); assert.equal(state().account, "a");
	const rev = state().policyState.revision;
	for (const [a, b] of [[51, 74], [70, 52], [50, 74]]) { acct("a").left = a; acct("b").left = b; c.select(); assert.equal(state().account, "a"); }
	assert.equal(state().policyState.revision, rev, "nothing rewritten");
	acct("b").left = 76; c.select(); assert.equal(state().account, "b", "a strictly higher band moves it once");
	acct("a").left = 99; c.select(); assert.equal(state().account, "b", "a is in the same band (75-99) now: stays");
	assert.equal(state().accounts.codex, "x", "one account per family");
});
