// @area health @speed pr
// brook 2026-11-20 ("the account-routing area below its floor ... fix at the root"): the usage CLI had no test, so its
// lines counted as unrun. Rule: `usage-cli [hours] [by]` prints the token table and the accounts' windows; a bad
// argument prints the usage line; `backfill-log` copies the jsonl into the event log.
import "./phi-host.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { seed } from "../helpers/phi-state.mjs";

const cli = new URL("../../plugins/account/usage-cli.ts", import.meta.url).pathname;
const home = () => {
	const d = mkdtempSync(join(tmpdir(), "usage-cli-")), at = new Date().toISOString();
	const turn = (session, trigger, total) => JSON.stringify({ at, session, trigger, turn: 0, provider: "phi-anthropic", model: "opus", account: "a", input: total, output: 0, cacheRead: 0, cacheWrite: 0, total });
	writeFileSync(join(d, "usage-turns.jsonl"), [turn("s1", "user", 900), turn("s2", "wait-check", 100)].join("\n") + "\n");
	seed(d, "accounts-usage.json", { a: { left: 40, fiveHourResetsAt: "2026-11-20T10:00:00Z", coolUntil: new Date(Date.now() + 3_600_000).toISOString() } });
	return { PATH: process.env.PATH, HOME: d, PHI_HOME: d, STATE_EVENTS: join(d, "events"), USAGE_SOURCE: "file" };
};
const run = (env, ...a) => spawnSync(process.execPath, [cli, ...a], { env: { ...env, NODE_V8_COVERAGE: process.env.NODE_V8_COVERAGE ?? "" }, encoding: "utf8" });

test("usage-cli prints the heaviest trigger first and each account's window", () => {
	const r = run(home(), "24", "trigger");
	assert.equal(r.status, 0, r.stderr);
	assert.match(r.stdout, /Last 24 h, 2 turns, by trigger/);
	assert.ok(r.stdout.indexOf("user") < r.stdout.indexOf("wait-check"), r.stdout);
	assert.match(r.stdout, /a\s+left 40%\s+5h reset 2026-11-20T10:00.*cooling until/);
	assert.match(run(home(), "24", "account").stdout, /^a\s+1K/m);
});

test("usage-cli: a bad argument prints the usage line; --help exits 0", () => {
	assert.equal(run(home(), "nope").status, 1);
	const h = run(home(), "--help");
	assert.equal(h.status, 0); assert.match(h.stdout, /^usage: usage-cli \[hours=24\]/);
});

test("usage-cli backfill-log copies the turns into the event log once", () => {
	const env = home();
	assert.match(run(env, "backfill-log").stdout, /copied 2 turns/);
	assert.match(run(env, "backfill-log").stdout, /copied 0 turns/);
});
