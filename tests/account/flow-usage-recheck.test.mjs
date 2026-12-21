// @area models @speed commit
// brook 2026-12-06: live() keeps a limited account blocked until a usage reading taken after `until` shows quota. The
// hub's poll failed for days ("fetch failed"), so Codex (apple) stayed blocked. A session re-reads usage itself for
// limited accounts whose `until` has passed with no newer reading, at most every RECHECK_MS.
import "./phi-host.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { RECHECK_MS, needsReading, recheck, resetRecheck } from "../../plugins/account/usage-recheck.ts";

const MIN = 60_000, NOW = 1000 * MIN;
const ev = (account, until) => ({ v: 1, at: NOW - 60 * MIN, account, model: "m", kind: "limit", scope: "account", until });
const acct = (id, readAt) => ({ id, family: "codex", usable: true, left: 50, readAt });

test("only a limit whose time has passed and has no reading after it needs one", () => {
	const events = [ev("past", NOW - MIN), ev("read", NOW - MIN), ev("future", NOW + MIN), { ...ev("auth", NOW - 2 * MIN), kind: "auth" }];
	const accounts = [acct("past", NOW - 90 * MIN), acct("read", NOW - 10), acct("future", 0), acct("auth", 0)];
	assert.deepEqual(needsReading(events, accounts, NOW), ["past"]);
});

test("recheck reads usage when needed, at most every RECHECK_MS, and never when nothing needs it", async () => {
	resetRecheck();
	let reads = 0; const read = async () => { reads++; };
	const events = [ev("apple", NOW - MIN)], accounts = [acct("apple", NOW - 3 * 24 * 60 * MIN)];
	assert.equal(recheck([], accounts, NOW, read), undefined);
	await recheck(events, accounts, NOW, read);
	assert.equal(recheck(events, accounts, NOW + MIN, read), undefined, "not again within RECHECK_MS");
	await recheck(events, accounts, NOW + RECHECK_MS, read);
	assert.equal(reads, 2);
	resetRecheck();
	assert.equal(await recheck(events, accounts, NOW, async () => { throw new Error("fetch failed"); }), undefined, "a failed read never throws");
});
