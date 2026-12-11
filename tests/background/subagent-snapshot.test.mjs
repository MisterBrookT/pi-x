// @area background/subagents @speed pr
// brook 11-10: "is that 30mins, you check that, right? instead of seeing it as a failure? just like our chat mechanism".
// The tracker's 30/60 quiet checks decide; the package's 30-min kill must not fire first. 24 h is only a forgotten-run net.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createJiti } from "jiti";
const jiti = createJiti(import.meta.url);
const DAY = 86_400_000;

for (const name of ["worker", "scout"]) {
	test(`${name} runs are not killed at 30 min (timeoutMs 24 h)`, () => {
		const fm = readFileSync(new URL(`../../agents/${name}.md`, import.meta.url), "utf8").split("---")[1];
		assert.match(fm, /^timeoutMs: 86400000$/m);
	});
}

test("the async launch uses the agent's timeout, not the 30-min default", async () => {
	const { resolveSingleAgentLaunchTimeout } = await jiti.import("../../plugins/subagents/backend/src/runs/foreground/subagent-executor.js");
	const { WAIT_CHECKS } = await jiti.import("../../plugins/shared/tracker.ts");
	const r = resolveSingleAgentLaunchTimeout({ agent: "worker", task: "x" }, true, DAY);
	assert.equal(r.timeoutMs, DAY);
	assert.ok(r.timeoutMs > (WAIT_CHECKS[0] + WAIT_CHECKS[1]) * 60_000, "both quiet checks fire long before any kill");
});

// brook 11-10 ("agreed", phi-vs-codex-timing.md): facts only, no "Looks stuck" verdict; the 30→60→decide tracker is the one rule.
test("a quiet check on a helper says what it is doing, as facts with no stuck verdict", async () => {
	const { mkdtempSync, mkdirSync, writeFileSync } = await import("node:fs");
	const { subagentSnapshot } = await jiti.import("../../plugins/background/subagent-snapshot.ts");
	const dir = mkdtempSync("/tmp/snap-"), now = 10 * 3_600_000;
	const put = (id, step) => { mkdirSync(`${dir}/${id}`); writeFileSync(`${dir}/${id}/status.json`, JSON.stringify({ steps: [step] })); };
	put("busy", { lastActivityAt: now - 60_000, turnCount: 40, recentTools: [{ tool: "bash", args: "npm test" }, { tool: "edit", args: "a.ts" }, { tool: "bash", args: "git commit" }] });
	put("idle", { lastActivityAt: now - 20 * 60_000, turnCount: 12, recentTools: [{ tool: "bash", args: "sleep" }] });
	put("loop", { lastActivityAt: now, turnCount: 9, recentTools: Array(3).fill({ tool: "bash", args: "curl x" }) });
	// brook 11-18: metadata only, no tool details; the main agent checks the work itself.
	assert.match(subagentSnapshot("busy", now, dir), /last activity 1 min ago; 40 turns\.$/);
	assert.match(subagentSnapshot("idle", now, dir), /20 min ago/);
	assert.doesNotMatch(subagentSnapshot("loop", now, dir), /recent:/);
	for (const id of ["busy", "idle", "loop"]) assert.doesNotMatch(subagentSnapshot(id, now, dir), /stuck|progress/i);
	assert.equal(subagentSnapshot("missing", now, dir), "");
});
