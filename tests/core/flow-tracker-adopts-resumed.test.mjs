// @area background/subagents @speed commit
import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";
const jiti = createJiti(import.meta.url);
const { adoptRunning } = await jiti.import("../../plugins/background/adopt-running.ts");
const { createTracker } = await jiti.import("../../plugins/shared/tracker.ts");

test("after /reload, a running helper the tracker never saw start (auto-resumed id) gets a check time (brook 11-10: 'check time has gone')", () => {
	const t = createTracker(() => {}, () => {});
	const subagents = new Map();
	adoptRunning(t, subagents, [{ asyncId: "wf2", mode: "workflow", agents: ["worker", "worker"], status: "running" }], 1000);
	assert.ok(t.get("subagent", "wf2"));
	assert.ok(subagents.has("wf2"));
	adoptRunning(t, subagents, [{ asyncId: "wf2", mode: "workflow", agents: ["worker"], status: "running" }], 99999);
	assert.equal(t.get("subagent", "wf2").at, 1000, "already tracked: left alone");
});

test("a tracked helper that stopped without 'complete' leaves the count (brook 11-10: '3 agents' for 2)", async () => {
	const { dropFinished } = await jiti.import("../../plugins/background/adopt-running.ts");
	const t = createTracker(() => {}, () => {});
	const subagents = new Map([["old", {}], ["new", {}], ["live", {}]]);
	t.started("subagent", "old", "w", 0); t.started("subagent", "new", "w", 99_000); t.started("subagent", "live", "w", 0);
	dropFinished(t, subagents, [{ asyncId: "live" }], 100_000);
	assert.deepEqual([...subagents.keys()].sort(), ["live", "new"]);
});

test("no helpers left: the last tracked one is dropped (a done run stayed in [ACTIVE BACKGROUND WORK], brook 11-10)", async () => {
	const { dropFinished } = await jiti.import("../../plugins/background/adopt-running.ts");
	const t = createTracker(() => {}, () => {});
	const subagents = new Map([["done", {}]]); t.started("subagent", "done", "w", 0);
	dropFinished(t, subagents, [], 100_000);
	assert.equal(subagents.size, 0); assert.equal(t.list().length, 0);
});

// brook 11-18 ("such block ... doesn't have any information"): the background note names each run's task, not only "worker".
test("a running subagent is labelled by its task, also when it was first seen with only its agent name", () => {
	const t = createTracker(() => {}, () => {});
	t.started("subagent", "r1", "worker", 0);
	const job = { asyncId: "r1", agents: ["worker"], status: "running", steps: [{ agent: "worker", task: "Score the sealed bf16 set on the A800s and report" }] };
	adoptRunning(t, new Map([["r1", {}]]), [job], 10);
	assert.match(t.get("subagent", "r1").label, /^Score the sealed bf16 set/);
	adoptRunning(t, new Map(), [{ asyncId: "r2", agents: ["scout"], status: "running", steps: [{ agent: "scout" }] }], 10);
	assert.equal(t.get("subagent", "r2").label, "scout", "no task: the agent name");
});
