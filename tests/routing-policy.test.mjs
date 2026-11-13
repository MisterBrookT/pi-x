// @area models @speed fast
// brook 11-13: "robust but elastic, we can easily change the rule"; "one switch, everything switch".
// Fable 2 accounts, Opus 3, gpt-6.1-sol 2, then a visible stop. One pure function decides (plugins/core/route-decide.ts);
// failures live in an append-only log and route.json is only a printout (plugins/core/route-log.ts).
import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_RULE, decide, live, validRule } from "../plugins/core/route-decide.ts";
import { EXHAUSTED, ROUTER_V, WAIT, appendEvent, current, readEvents, record, untilFor } from "../plugins/core/route-log.ts";

const [FABLE, OPUS, SOL] = DEFAULT_RULE.map(s => s.model);
const MIN = 60_000, NOW = 100 * MIN;
const acct = (id, family = "claude", more = {}) => ({ id, family, usable: true, ...more });
const ACCTS = () => [acct("a"), acct("b"), acct("c"), acct("x", "codex"), acct("y", "codex")];
const ev = (account, model, more = {}) => ({ v: ROUTER_V, at: NOW - MIN, account, model, kind: "limit", scope: "model", until: NOW + 30 * MIN, ...more });
const pick = d => d && [d.model, d.account, d.accounts];

test("the default rule is Fable 2, Opus 3, Sol 2; a wrong rule is refused", () => {
	assert.deepEqual(DEFAULT_RULE.map(s => [s.model, s.budget]), [["pix-anthropic/claude-fable-5-2", 2], ["pix-anthropic/claude-opus-5-5", 3], ["pix-codex/gpt-6.1-sol", 2]]);
	for (const rule of [[], [{ model: "x", family: "claude", budget: 1 }], [{ model: "a/b", family: "claude", budget: 0 }], [{ model: "a/b", family: "other", budget: 1 }], [{ model: "a/b", family: "claude", budget: 1 }, { model: "a/b", family: "claude", budget: 1 }]])
		assert.equal(validRule(rule), false);
});

// One row per case: accounts, failures, pin -> model, account, the stage's accounts in order.
const CASES = [
	["nothing failed: Fable on the first account, 2 accounts of budget", {}, [FABLE, "a", ["a", "b"]]],
	["one Fable limit: the other account, and c is not a third Fable try", { events: [ev("a", FABLE)] }, [FABLE, "b", ["b"]]],
	["two Fable limits: Opus, on the same accounts again", { events: [ev("a", FABLE), ev("b", FABLE)] }, [OPUS, "a", ["a", "b", "c"]]],
	["the same failure reported 3 times is one failure", { events: [ev("a", FABLE), ev("a", FABLE), ev("a", FABLE)] }, [FABLE, "b", ["b"]]],
	["an account-wide failure is out for both Claude stages", { events: [ev("a", FABLE, { scope: "account" }), ev("b", FABLE)] }, [OPUS, "b", ["b", "c"]]],
	["a login failure is account-wide too", { events: [ev("a", FABLE, { kind: "auth", scope: "account" })] }, [FABLE, "b", ["b"]]],
	["Opus used up as well: Sol", { events: [ev("a", FABLE), ev("b", FABLE), ev("a", OPUS), ev("b", OPUS), ev("c", OPUS)] }, [SOL, "x", ["x", "y"]]],
	["everything used up: a stop, no silent further model", { events: [ev("a", FABLE), ev("b", FABLE), ev("a", OPUS), ev("b", OPUS), ev("c", OPUS), ev("x", SOL), ev("y", SOL)] }, undefined],
	["0% left, switched off or signed out: skipped in every stage", { accounts: [acct("a", "claude", { left: 0 }), acct("b", "claude", { usable: false }), acct("c"), acct("x", "codex")] }, [FABLE, "c", ["c"]]],
	["no Claude account at all: Sol", { accounts: [acct("a", "claude", { usable: false }), acct("x", "codex")] }, [SOL, "x", ["x"]]],
	["the highest band of % left leads; inside a band the listed order stays", { accounts: [acct("a", "claude", { left: 60 }), acct("b", "claude", { left: 90 }), acct("c", "claude", { left: 80 })] }, [FABLE, "b", ["b", "c"]]],
	["a small difference inside one band changes nothing", { accounts: [acct("a", "claude", { left: 51 }), acct("b", "claude", { left: 74 })] }, [FABLE, "a", ["a", "b"]]],
	["an unknown reading is the lowest band, still usable", { accounts: [acct("a"), acct("b", "claude", { left: 10 })] }, [FABLE, "b", ["b", "a"]]],
	["a pinned account is the only one tried", { pin: { claude: "c" } }, [FABLE, "c", ["c"]]],
	["a pinned account that hit the Fable limit: Opus on it, never another account", { pin: { claude: "c" }, events: [ev("c", FABLE)] }, [OPUS, "c", ["c"]]],
	["a pinned account that is switched off: Claude is skipped, never another Claude account", { pin: { claude: "b" }, accounts: [acct("a"), acct("b", "claude", { usable: false }), acct("x", "codex")] }, [SOL, "x", ["x"]]],
	["a failure on a model the rule no longer has counts for nothing", { events: [ev("a", "pix-anthropic/old"), ev("b", "pix-anthropic/old")] }, [FABLE, "a", ["a", "b"]]],
];
for (const [name, c, want] of CASES) test(`decide: ${name}`, () => {
	const args = [DEFAULT_RULE, c.accounts ?? ACCTS(), c.events ?? [], NOW, c.pin];
	const d = decide(...args);
	assert.deepEqual(pick(d), want);
	assert.deepEqual(decide(...args), d, "the same inputs give the same answer");
	assert.deepEqual(pick(decide(DEFAULT_RULE, args[1], [...args[2]].reverse(), NOW, c.pin)), want, "the order of the log does not matter");
});

test("decide names one account per family, so a Codex stage later uses the same one in every session", () => {
	assert.deepEqual(decide(DEFAULT_RULE, ACCTS(), [], NOW).lead, { claude: "a", codex: "x" });
});

test("recovery needs a usage reading taken after the reset time: not the clock alone, not an early reading", () => {
	const until = NOW + 30 * MIN, events = [ev("a", FABLE, { until })];
	const one = more => [acct("a", "claude", more), acct("x", "codex")];
	const at = (now, more) => decide(DEFAULT_RULE, one(more), events, now)?.model;
	assert.equal(at(NOW, { left: 80, readAt: NOW }), OPUS);
	assert.equal(at(until + MIN, { left: 80, readAt: NOW + 5 * MIN }), OPUS, "a good reading from before the reset proves nothing");
	assert.equal(at(until + 600 * MIN, {}), OPUS, "time passing alone moves nothing");
	assert.equal(at(until + 2 * MIN, { left: 0, readAt: until + MIN }), SOL, "a reading after the reset that shows 0% keeps it out");
	assert.equal(at(until + 2 * MIN, { left: 80, readAt: until + MIN }), FABLE, "a reading after the reset that shows quota brings it back");
});

test("a failure of an account that was switched off or removed ends at its time and holds no budget slot for ever", () => {
	const events = [ev("gone", FABLE), ev("off", FABLE)], accounts = [acct("a"), acct("b"), acct("off", "claude", { usable: false })];
	assert.deepEqual(pick(decide(DEFAULT_RULE, accounts, events, NOW)), [OPUS, "a", ["a", "b"]], "while they last, both count");
	assert.deepEqual(pick(decide(DEFAULT_RULE, accounts, events, NOW + 31 * MIN)), [FABLE, "a", ["a", "b"]]);
	assert.equal(live(events, accounts, NOW + 31 * MIN).length, 0);
});

test("a login failure can get no usage reading: it ends at its time, and the next request tries the account once more", () => {
	const events = [ev("a", FABLE, { kind: "auth", scope: "account", until: NOW + 30 * MIN })], accounts = [acct("a", "claude", { left: 80, readAt: NOW - 600 * MIN }), acct("b")];
	assert.equal(decide(DEFAULT_RULE, accounts, events, NOW + 29 * MIN).account, "b");
	assert.equal(decide(DEFAULT_RULE, accounts, events, NOW + 31 * MIN).account, "a");
});

test("a short limit waits for the time the answer named, not for the weekly reset (audit 11-13: closed a stage for 6 h)", () => {
	const h = home();
	record(h, FABLE, "a", { kind: "limit", scope: "model", reset: NOW + 2 * MIN }, NOW);
	record(h, FABLE, "b", { kind: "limit", scope: "model" }, NOW);
	assert.deepEqual(readEvents(h, NOW).map(e => e.until - NOW), [2 * MIN, WAIT.unknownMs]);
});

test("a newer failure of the same account replaces the older one", () => {
	const events = [ev("a", FABLE, { at: NOW - 50 * MIN, until: NOW - 20 * MIN }), ev("a", FABLE, { at: NOW - MIN, until: NOW + 30 * MIN })];
	assert.equal(decide(DEFAULT_RULE, [acct("a", "claude", { left: 90, readAt: NOW - 10 * MIN }), acct("x", "codex")], events, NOW).model, OPUS);
});

test("changing the rule keeps what is known about accounts", () => {
	const rule = [{ model: SOL, family: "codex", budget: 1 }, { model: OPUS, family: "claude", budget: 2 }];
	const events = [ev("a", FABLE, { scope: "account" }), ev("b", FABLE), ev("x", SOL)];
	assert.deepEqual(pick(decide(rule, ACCTS(), events, NOW)), [OPUS, "b", ["b", "c"]]);
});

const home = () => mkdtempSync(join(tmpdir(), "routing-"));
const inputs = (h, more = {}) => ({ home: h, rule: DEFAULT_RULE, accounts: ACCTS(), now: NOW, find: () => ({}), ...more });
const printed = h => JSON.parse(readFileSync(join(h, "route.json"), "utf8"));

test("the log: failures of this code version count; lines of another version, torn or wrong lines are ignored", () => {
	const h = home();
	appendEvent(h, ev("a", FABLE));
	appendFileSync(join(h, "route-events.jsonl"), JSON.stringify({ ...ev("b", FABLE), v: ROUTER_V + 1 }) + "\n" + JSON.stringify({ ...ev("b", FABLE), v: 0 }) + "\n{\"v\":1,\"acc\n" + JSON.stringify({ v: ROUTER_V, account: "b" }) + "\nnot json\n");
	assert.deepEqual(readEvents(h, NOW).map(e => e.account), ["a"]);
	assert.deepEqual(pick(current(inputs(h))), [FABLE, "b", ["b"]], "an old session's line did not use up b");
	const before = readFileSync(join(h, "route-events.jsonl"), "utf8");
	current(inputs(h));
	assert.equal(readFileSync(join(h, "route-events.jsonl"), "utf8"), before, "deciding never writes the log");
});

test("two sessions see the same model and account; one session's real limit moves both on their next request", () => {
	const h = home();
	assert.deepEqual(pick(current(inputs(h))), pick(current(inputs(h))));
	record(h, FABLE, "a", { kind: "limit", scope: "model" }, NOW);
	for (let session = 0; session < 2; session++) assert.deepEqual(pick(current(inputs(h))), [FABLE, "b", ["b"]]);
});

test("route.json is a printout: it names model and account, and deleting or corrupting it changes no decision", () => {
	const h = home();
	for (const id of ["a", "b"]) record(h, FABLE, id, { kind: "limit", scope: "model" }, NOW);
	const d = current(inputs(h)), p = printed(h);
	assert.deepEqual([p.provider, p.model, p.account, p.accounts, p.stage], ["pix-anthropic", "claude-opus-5-5", "a", { claude: "a", codex: "x" }, 1]);
	for (const junk of ["{", JSON.stringify({ provider: "pix-codex", model: "gpt-6.1-sol", account: "y", accounts: { claude: "c" }, policyState: { stage: 2, records: [] } })]) {
		writeFileSync(join(h, "route.json"), junk);
		assert.deepEqual(current(inputs(h)), d);
		assert.equal(printed(h).account, "a", "and it is printed again");
	}
	const since = printed(h).since;
	current(inputs(h, { now: NOW + 1 }));
	assert.equal(printed(h).since, since, "an unchanged decision is not rewritten");
});

test("a model missing from the registry, or a wrong rule, fails before anything is written; a used-up rule stops with the notice", () => {
	const h = home();
	assert.throws(() => current(inputs(h, { find: (p, id) => id === "gpt-6.1-sol" ? undefined : {} })), /Auto model unavailable: pix-codex\/gpt-6.1-sol/);
	assert.throws(() => current(inputs(h, { rule: [] })), /Invalid routing policy/);
	assert.equal(existsSync(join(h, "route.json")), false);
	assert.throws(() => current(inputs(h, { accounts: [] })), new RegExp(EXHAUSTED.slice(0, 20)));
	assert.equal(printed(h).reason, "Auto exhausted");
});

test("how long a failure waits: the reset time when known, 30 min when not, never under 1 min or over 6 h", () => {
	assert.equal(untilFor(NOW, NOW + 90 * MIN), NOW + 90 * MIN);
	assert.equal(untilFor(NOW), NOW + WAIT.unknownMs);
	assert.equal(untilFor(NOW, NOW - 5), NOW + WAIT.unknownMs, "a reset time in the past is not known");
	assert.equal(untilFor(NOW, NOW + 1), NOW + WAIT.minMs);
	assert.equal(untilFor(NOW, NOW + 99 * 3600_000), NOW + WAIT.maxMs);
});

test("3 processes append at once: every line is whole and none is lost", async () => {
	const h = home(), each = 200;
	const script = `import { appendEvent } from ${JSON.stringify(join(import.meta.dirname, "../plugins/core/route-log.ts"))};
		for (let i = 0; i < ${each}; i++) appendEvent(${JSON.stringify(h)}, { at: ${NOW}, account: process.argv[1] + "-" + i, model: ${JSON.stringify(FABLE)}, kind: "limit", scope: "model", until: ${NOW + MIN} });`;
	await Promise.all(["p", "q", "r"].map(name => new Promise((ok, no) => execFile(process.execPath, ["--input-type=module", "-e", script, name], e => e ? no(e) : ok())))); 
	const lines = readFileSync(join(h, "route-events.jsonl"), "utf8").split("\n").filter(Boolean);
	assert.equal(lines.length, 3 * each);
	assert.equal(new Set(readEvents(h, NOW).map(e => e.account)).size, 3 * each, "each line parses and is its own event");
});
