// @area health @speed pr
// brook 2026-11-20 ("the account-routing area below its floor ... fix at the root"): the backfill CLI had no test.
// Rule: `usage-backfill [hours]` reads Pi session logs read-only, names each by its session_info, and prints the
// trigger, part and session tables.
import "./phi-host.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const cli = new URL("../../plugins/account/usage-backfill.ts", import.meta.url).pathname;

test("usage-backfill prints trigger, part and session tables from session logs", () => {
	const home = mkdtempSync(join(tmpdir(), "usage-backfill-")), dir = join(home, ".pi/agent/sessions/--x--");
	mkdirSync(dir, { recursive: true });
	const ts = new Date().toISOString(), usage = { input: 500, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 510, cost: { total: 0 } };
	writeFileSync(join(dir, "2026-11-20_abcdefgh.jsonl"), [
		{ type: "session_info", name: "phi-work" },
		{ type: "message", timestamp: ts, message: { role: "user", content: "fix it" } },
		{ type: "message", timestamp: ts, message: { role: "assistant", provider: "phi-anthropic", model: "opus", stopReason: "stop", usage } },
	].map(e => JSON.stringify(e)).join("\n") + "\nnot json\n");
	const r = spawnSync(process.execPath, [cli, "24"], { env: { PATH: process.env.PATH, HOME: home, NODE_V8_COVERAGE: process.env.NODE_V8_COVERAGE ?? "" }, encoding: "utf8" });
	assert.equal(r.status, 0, r.stderr);
	for (const by of ["trigger", "part", "session"]) assert.match(r.stdout, new RegExp(`Last 24 h from session logs, 1 responses, by ${by}`));
	assert.match(r.stdout, /^phi-work\s+510/m);
});
