// @area background/subagents @speed pr
// @passes-on-base dropped the WAIT_CHECKS re-export assertion (knip cleanup)
// brook 11-10: "they can split from the role ... just in code part, they can organized together, share some mechanism
// and code"; on checks: "just as we said 30->60->decide, is enough."
// One tracker for background jobs, subagents and chat. Rules, one test per rule per role:
//   ended -> one line; asked -> the question once; quiet -> 30, then 60, then the agent picks; nothing else wakes.
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createEventBus } from "@earendil-works/pi-coding-agent";
import { createJiti } from "jiti";
const agentDir = mkdtempSync(join(tmpdir(), "phi-tracker-agent-"));
process.env.PI_CODING_AGENT_DIR = agentDir;
const jiti = createJiti(import.meta.url);
const T = await jiti.import("../../plugins/shared/tracker.ts");
const W = await jiti.import("../../plugins/chat/waiting.ts");
const { quietSubagentAttention, subagentConfigPath } = await jiti.import("../../plugins/background/subagent-settings.ts");
const registerBackground = await jiti.import("../../plugins/background/index.ts", { default: true });

const M = 60_000;
const ROLES = ["background", "subagent", "chat"];
const make = () => { const wakes = []; return { wakes, t: T.createTracker(w => wakes.push(w)) }; };

for (const role of ROLES) {
	test(`${role}: ended wakes once with one line`, () => {
		const { wakes, t } = make();
		t.started(role, "a", "label", 0);
		t.ended(role, "a", "Job a: completed\nlots of output");
		assert.deepEqual(wakes, [{ role, id: "a", kind: "ended", text: "Job a: completed" }]);
		assert.equal(t.list().length, 0);
	});

	test(`${role}: asked wakes with the question once, no second alert`, () => {
		const { wakes, t } = make();
		t.started(role, "a", "label", 0);
		t.asked(role, "a", "Which branch?", 5 * M);
		t.asked(role, "a", "Which branch?", 6 * M);
		assert.deepEqual(wakes.map(w => [w.kind, w.text]), [["asked", "Which branch?"]]);
		assert.match(t.cover(35 * M)[0], /no news for 30 min/, "a question restarts 'no news for'");
	});

	test(`${role}: no other wake (start, list, line, clear)`, () => {
		const { wakes, t } = make();
		t.started(role, "a", "label", 0);
		assert.match(T.trackerLine(t.list(), 30 * M), /^\[ACTIVE BACKGROUND WORK\] .*a \(label\); next check \d\d:\d\d\./);
		t.cover(1 * M); t.cover(40 * M);
		t.ended(role, "a");  // ended without text: the role delivered its own message
		t.clear();
		assert.deepEqual(wakes, []);
	});
}

test("chat waits share the session's one schedule: no per-wait check, the reply ends the wait", () => {
	let w = W.sentNote({ waits: [], notices: [] }, { to: "phi", at: 0 }, true);
	assert.equal(w.waits[0].check, undefined);
	assert.deepEqual([30, 90, 500].map(m => W.tick(w, new Map([["phi", "busy"]]), m * M).wakes.length), [0, 0, 0], "the chat tick never sends quiet checks");
	w = W.receivedNote(w, { from: "phi" });
	assert.equal(w.waits.length, 0, "the reply (the one wake) ends the wait");
});