// @area background/subagents @speed commit
// brook 11-10: "make our whole repo easy to diagnose and fix; each part clear." One owner for pi-subagents' config.json:
// the one-time cleanup of the caps Phi once wrote (brook 11-09: no subagent ceiling) moved from
// plugins/subagents/clear-agent-limits.ts into plugins/background/subagent-settings.ts, and the allowlist entry is gone.
import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("quietSubagentAttention also drops the old caps", async () => {
	const { quietSubagentAttention } = await import("../../plugins/background/subagent-settings.ts");
	const cfg = join(mkdtempSync(join(tmpdir(), "nocap-")), "config.json");
	writeFileSync(cfg, JSON.stringify({ globalConcurrencyLimit: 4, maxActiveAsyncRunsPerSession: 4, maxSubagentSpawnsPerRun: 8, maxSubagentSpawnsPerSession: 24, parallel: { maxTasks: 4, concurrency: 4 }, other: 1 }));
	quietSubagentAttention(cfg);
	const c = JSON.parse(readFileSync(cfg, "utf8"));
	for (const k of ["globalConcurrencyLimit", "maxActiveAsyncRunsPerSession", "maxSubagentSpawnsPerRun", "maxSubagentSpawnsPerSession", "parallel"]) assert.equal(k in c, false, k);
	assert.equal(c.other, 1);
	assert.equal(c.toolActivation, "eager");
});

test("one writer: clear-agent-limits.ts is gone and the allowlist has no entry", () => {
	assert.equal(existsSync(new URL("../../plugins/subagents/clear-agent-limits.ts", import.meta.url)), false);
	// The one-owner allowlist is the base's (phi tests/one-owner.json), checked there.
});
