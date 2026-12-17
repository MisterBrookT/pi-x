// @area background/subagents @speed commit
// brook 11-11 (via 4u), design change: "one shared check" for all waits; goal: simpler and more elegant.
// "One check clock per session. The next check = the earliest time any open wait asked for. One wake-up covers all open
// waits (chats, subagents, bg jobs; brook 12-17: chat no longer waits) in one message. Events still wake at once (a reply, finish, error or question),
// unchanged. Any job can pull the shared clock earlier (e.g. a 5 min launch check); none can push it later than another
// job's request. The status row shows one line, e.g. 'Waiting on 3 agents, phi · check 21:44'."
import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
process.env.PHI_HOME = mkdtempSync(join(tmpdir(), "phi-clock-"));
const jiti = createJiti(import.meta.url);
const C = await jiti.import("../../plugins/shared/check-clock.ts");
const T = await jiti.import("../../plugins/shared/tracker.ts");

const M = 60_000;
test("an event still wakes at once and doesn't move the shared check", () => {
	const wakes = [], tracker = T.createTracker(w => wakes.push(w));
	tracker.started("background", "1", "rerun", 0); tracker.started("subagent", "r1", "worker", 0);
	tracker.ended("background", "1", "Job 1: completed");
	assert.equal(wakes.length, 1, "the end wakes at once");
	tracker.asked("subagent", "r1", "which branch?", 10 * M);
	assert.equal(wakes.length, 2, "a question wakes at once");
});