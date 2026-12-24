// @area models @speed pr
// The failure log and its recovery rule (brook 11-13), kept under the per-session rotation (brook 11-16, see
// tests/account/flow-route-rotate.test.mjs). One pure function decides (plugins/account/route-decide.ts);
// failures live in an append-only log and route.json is only a printout (plugins/account/route-log.ts).
import "./phi-host.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decide, live } from "../../plugins/account/route-decide.ts";
const DEFAULT_MODELS = [{ model: "phi-anthropic/claude-opus-5-5", family: "claude" }, { model: "phi-codex/gpt-6.2-sol", family: "codex" }];
import { ROUTER_V, WAIT, appendEvent, current, readEvents, record, untilFor } from "../../plugins/account/route-log.ts";
import { logRead as __lr, logClear as __lc, logAdd as __la } from "../../plugins/shared/phidb.ts";
import { phiState } from "../helpers/phi-state.mjs";
const routeEvents = h => __lr("route-event", 0, h).map(r => r.data);

const [OPUS, SOL] = DEFAULT_MODELS.map(s => s.model);
const decideAt = (accounts, events, now) => decide(DEFAULT_MODELS, accounts, events, now, [], "s");
const MIN = 60_000, NOW = 100 * MIN;
const acct = (id, family = "claude", more = {}) => ({ id, family, usable: true, ...more });
const ACCTS = () => [acct("a"), acct("b"), acct("c"), acct("x", "codex"), acct("y", "codex")];
const ev = (account, model, more = {}) => ({ v: ROUTER_V, at: NOW - MIN, account, model, kind: "limit", scope: "model", until: NOW + 30 * MIN, ...more });
const pick = d => d && [d.model, d.account, d.accounts];

test("recovery needs a usage reading taken after the reset time: not the clock alone, not an early reading", () => {
	const until = NOW + 30 * MIN, events = [ev("a", OPUS, { until })];
	const one = more => [acct("a", "claude", more), acct("x", "codex")];
	const at = (now, more) => decideAt(one(more), events, now)?.model;
	assert.equal(at(NOW, { left: 80, readAt: NOW }), SOL);
	assert.equal(at(until + MIN, { left: 80, readAt: NOW + 5 * MIN }), SOL, "a good reading from before the reset proves nothing");
	assert.equal(at(until + 600 * MIN, {}), SOL, "time passing alone moves nothing");
	assert.equal(at(until + 2 * MIN, { left: 0, readAt: until + MIN }), SOL, "a reading after the reset that shows 0% keeps it out");
	assert.equal(at(until + 2 * MIN, { left: 80, readAt: until + MIN }), OPUS, "a reading after the reset that shows quota brings it back");
});

test("a failure of an account that was switched off or removed ends at its time", () => {
	const events = [ev("gone", OPUS), ev("off", OPUS)], accounts = [acct("a"), acct("off", "claude", { usable: false })];
	assert.equal(live(events, accounts, NOW).length, 2, "while they last, both count");
	assert.equal(live(events, accounts, NOW + 31 * MIN).length, 0);
});

test("a login failure can get no usage reading: it ends at its time, and the next request tries the account once more", () => {
	const events = [ev("a", OPUS, { kind: "auth", scope: "account", until: NOW + 30 * MIN })], accounts = [acct("a", "claude", { left: 80, readAt: NOW - 600 * MIN }), acct("b")];
	assert.equal(decideAt(accounts, events, NOW + 29 * MIN).account, "b");
	assert.equal(decideAt(accounts, events, NOW + 31 * MIN).account, "a");
});

test("a short limit waits for the time the answer named, not for the weekly reset (audit 11-13: closed a stage for 6 h)", () => {
	const h = home();
	record(h, OPUS, "a", { kind: "limit", scope: "model", reset: NOW + 2 * MIN }, NOW);
	record(h, OPUS, "b", { kind: "limit", scope: "model" }, NOW);
	assert.deepEqual(readEvents(h, NOW).map(e => e.until - NOW), [2 * MIN, WAIT.unknownMs]);
});

test("a newer failure of the same account replaces the older one", () => {
	const events = [ev("a", OPUS, { at: NOW - 50 * MIN, until: NOW - 20 * MIN }), ev("a", OPUS, { at: NOW - MIN, until: NOW + 30 * MIN })];
	assert.equal(decideAt([acct("a", "claude", { left: 90, readAt: NOW - 10 * MIN }), acct("x", "codex")], events, NOW).model, SOL);
});

const home = () => mkdtempSync(join(tmpdir(), "routing-"));
const inputs = (h, more = {}) => ({ home: h, models: DEFAULT_MODELS, accounts: ACCTS(), seats: [], session: "s", now: NOW, recheck: false, find: () => ({}), ...more });
const printed = h => phiState(h, "route.json");

test("the log: failures of this code version count; lines of another version, torn or wrong lines are ignored", () => {
	const h = home();
	appendEvent(h, ev("a", OPUS));
	for (const e of [{ ...ev("b", OPUS), v: ROUTER_V + 1 }, { ...ev("b", OPUS), v: 0 }, { v: ROUTER_V, account: "b" }, "not json"]) __la("route-event", e, NOW, h);
	assert.deepEqual(readEvents(h, NOW).map(e => e.account), ["a"]);
	assert.deepEqual(pick(current(inputs(h))), [OPUS, "b", ["b", "c"]], "an old session's line did not use up b");
	const before = JSON.stringify(routeEvents(h));
	current(inputs(h));
	assert.equal(JSON.stringify(routeEvents(h)), before, "deciding never writes the log");
});

test("route.json is a printout: it names model and account, and deleting or corrupting it changes no decision", () => {
	const h = home();
	record(h, OPUS, "a", { kind: "limit", scope: "model" }, NOW);
	const d = current(inputs(h)), p = printed(h);
	assert.deepEqual([p.provider, p.model, p.account], ["phi-anthropic", "claude-opus-5-5", "b"]);
	for (const junk of ["{", JSON.stringify({ provider: "phi-codex", model: "gpt-6.1-sol", account: "y" })]) {
		writeFileSync(join(h, "route.json"), junk);
		assert.deepEqual(current(inputs(h)), d);
		assert.equal(printed(h).account, "b", "and it is printed again");
	}
	const since = printed(h).since;
	current(inputs(h, { now: NOW + 1 }));
	assert.equal(printed(h).since, since, "an unchanged decision is not rewritten");
});

test("a model missing from the registry, or no model, fails before anything is written; nothing usable stops with the notice", () => {
	const h = home();
	assert.throws(() => current(inputs(h, { find: (p, id) => id === "gpt-6.2-sol" ? undefined : {} })), /Auto model unavailable: phi-codex\/gpt-6.2-sol/);
	assert.throws(() => current(inputs(h, { models: [] })), /Invalid routing policy/);
	assert.equal((phiState(h, "route.json") !== undefined), false);
	assert.throws(() => current(inputs(h, { accounts: [] })), /Auto stopped/);
	assert.equal(printed(h).reason, "Auto stopped");
});

// brook 12-06: the printout said provider phi-codex / reason "Auto exhausted" when nothing was usable, which read as a
// switch to codex. A stop names no model; its message names the accounts, their reset times and "/model to switch".
test("a stop names no model: the printout has no provider, and the message lists each account, its reset time and /model", () => {
	const h = home(), reset = NOW + 90 * MIN;
	const accounts = [acct("a", "claude", { left: 0, resetAt: reset }), acct("b", "claude", { usable: false }), acct("x", "codex", { left: 0, resetAt: reset })];
	let msg; try { current(inputs(h, { accounts })); } catch (e) { msg = e.message; }
	assert.match(msg, /^Auto stopped/);
	for (const id of ["a", "b", "x"]) assert.match(msg, new RegExp(`^${id}: `, "m"));
	assert.match(msg, /a: 0% left, resets \d+ \w+, \d\d:\d\d/);
	assert.match(msg, /\/model to switch/);
	assert.doesNotMatch(msg, /gpt|opus|phi-codex|phi-anthropic/);
	const p = printed(h);
	assert.deepEqual([p.provider, p.model, p.account, p.reason], [null, null, null, "Auto stopped"]);
	let locked; try { current(inputs(h, { accounts, ask: { locked: { model: OPUS, family: "claude" } } })); } catch (e) { locked = e.message; }
	assert.match(locked, /every claude account is out/);
	assert.doesNotMatch(locked, /^x: /m, "a locked stop lists only its provider's accounts");
});

test("how long a failure waits: the reset time when known, 30 min when not, including short and weekly resets", () => {
	assert.equal(untilFor(NOW, NOW + 90 * MIN), NOW + 90 * MIN);
	assert.equal(untilFor(NOW), NOW + WAIT.unknownMs);
	assert.equal(untilFor(NOW, NOW - 5), NOW + WAIT.unknownMs, "a reset time in the past is not known");
	assert.equal(untilFor(NOW, NOW + 1), NOW + 1);
	assert.equal(untilFor(NOW, NOW + 99 * 3600_000), NOW + 99 * 3600_000);
});

test("3 processes append at once: every line is whole and none is lost", async () => {
	const h = home(), each = 200;
	const script = `import ${JSON.stringify(join(import.meta.dirname, "phi-host.mjs"))}; import { appendEvent } from ${JSON.stringify(join(import.meta.dirname, "../../plugins/account/route-log.ts"))};
		for (let i = 0; i < ${each}; i++) appendEvent(${JSON.stringify(h)}, { at: ${NOW}, account: process.argv[1] + "-" + i, model: ${JSON.stringify(OPUS)}, kind: "limit", scope: "model", until: ${NOW + MIN} });`;
	await Promise.all(["p", "q", "r"].map(name => new Promise((ok, no) => execFile(process.execPath, ["--input-type=module", "-e", script, name], e => e ? no(e) : ok())))); 
	const lines = routeEvents(h);
	assert.equal(lines.length, 3 * each);
	assert.equal(new Set(readEvents(h, NOW).map(e => e.account)).size, 3 * each, "each line parses and is its own event");
});
