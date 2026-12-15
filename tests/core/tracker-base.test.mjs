// @area background/subagents @speed pr
// @passes-on-base test audit 2026-12-14: removes duplicate cases or shares one browser; same behaviour
// @passes-on-base repo split 3b (2026-12-10): personal-plugin cases moved to phi-personal; the base cases are unchanged
// brook 11-10: "they can split from the role ... just in code part, they can organized together, share some mechanism
// and code"; on checks: "just as we said 30->60->decide, is enough."
// The subagent side of the one tracker (pi-subagents config, the background plugin); the per-role rules are in tracker.test.mjs:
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
const { quietSubagentAttention, subagentConfigPath } = await jiti.import("../../plugins/subagents/subagent-settings.ts");
const registerBackground = await jiti.import("../../plugins/background/index.ts", { default: true });

const M = 60_000;

// The per-role tracker rules (ended, asked, no other wake) live in tests/core/tracker.test.mjs (test audit 2026-12-14: they were duplicated here).


// The subagent role: pi-subagents' "needs attention" and idle/thinking nudges are off via its settings; its completion
// and supervisor questions are the single wake.
test("Phi writes control.notifyOn: [] into pi-subagents' config, keeping other keys", () => {
	const path = subagentConfigPath();
	assert.equal(path, join(agentDir, "extensions", "subagent", "config.json"));
	mkdirSync(join(agentDir, "extensions", "subagent"), { recursive: true });
	writeFileSync(path, JSON.stringify({ scheduledRuns: { enabled: false }, control: { activeNoticeAfterMs: 5 } }));
	quietSubagentAttention();
	const c = JSON.parse(readFileSync(path, "utf8"));
	assert.deepEqual(c.control, { activeNoticeAfterMs: 5, notifyOn: [] });
	assert.deepEqual(c.scheduledRuns, { enabled: false });
});

// brook 11-10 (phi arch step 3b): "DROP what 0.87 already has, using config instead of patches: waitTool.enabled:false for bg_wait."
test("Phi turns pi-subagents' bg_wait tool off through waitTool.enabled:false and keeps the 24 h timeout", async () => {
	const path = subagentConfigPath();
	mkdirSync(join(agentDir, "extensions", "subagent"), { recursive: true });
	writeFileSync(path, JSON.stringify({ control: { notifyOn: [] }, intercomBridge: { mode: "off" }, waitTool: { defaultTimeoutMs: 5 } }));
	quietSubagentAttention();
	const c = JSON.parse(readFileSync(path, "utf8"));
	assert.deepEqual(c.waitTool, { defaultTimeoutMs: 5, enabled: false });
	assert.equal(c.timeoutMs, 86_400_000);
	assert.equal(c.asyncWidget, false, "Phi draws the subagent lines");
	const { loadConfig } = await jiti.import("../../node_modules/pi-subagents/src/extension/config.js");
	assert.equal(loadConfig().waitTool.enabled, false);
});

test("'needs attention' never reaches the agent: upstream drops every control event under Phi's config", async () => {
	quietSubagentAttention();
	const { loadConfig } = await jiti.import("../../node_modules/pi-subagents/src/extension/config.js");
	const C = await jiti.import("../../node_modules/pi-subagents/src/runs/shared/subagent-control.js");
	const config = C.resolveControlConfig(loadConfig().control);
	for (const reason of ["idle", "supervisor_request", "tool_failures"]) {
		const event = C.buildControlEvent({ type: "needs_attention", to: "needs_attention", runId: "r1", agent: "worker", message: "x", reason });
		assert.equal(C.claimControlNotification(config, event, new Set()), false, reason);
	}
	const thinking = C.buildControlEvent({ type: "active_long_running", to: "active_long_running", runId: "r1", agent: "worker", message: "x" });
	assert.equal(C.shouldNotifyControlEvent(config, thinking), false, "no long-running/thinking nudge either");
});

function bgHarness(t) {
	const pending = new Map(); let next = 0, now = 0;
	const timers = { setTimeout(cb, d) { pending.set(++next, { cb, d }); return next; }, clearTimeout(id) { pending.delete(id); } };
	const bus = createEventBus(), handlers = new Map(), messages = [];
	registerBackground({ events: bus, registerTool() {}, registerMessageRenderer() {}, on(n, h) { handlers.set(n, h); }, sendMessage(m, o) { messages.push({ m, o }); } }, timers, () => now);
	const ctx = { cwd: process.cwd(), mode: "tui", hasUI: false, sessionManager: { getSessionId: () => "s1" }, ui: { notify() {}, setStatus() {} } };
	handlers.get("session_start")({}, ctx);
	t.after(() => handlers.get("session_shutdown")({}, ctx));
	return { bus, messages, delays: () => [...pending.values()].map(x => x.d),
		fire: (at) => { now = at; const [id, x] = [...pending.entries()][0]; pending.delete(id); x.cb(); } };
}

test("subagent via the background plugin: started -> quiet 30, 60, then pick; asked restarts the clock with no wake; ended clears", (t) => {
	const h = bgHarness(t);
	h.bus.emit("subagent:async-started", { id: "r1", sessionId: "s1", agent: "worker" });
	assert.deepEqual(h.delays(), [30 * M]);
	h.bus.emit("pi-intercom:detach-request", { runId: "r1", requestId: "q1" });
	h.bus.emit("pi-intercom:detach-request", { runId: "r1", requestId: "q1" });
	assert.equal(h.messages.filter(x => x.o?.triggerTurn).length, 0, "the question already woke via upstream: no second alert");
	h.fire(30 * M);
	h.fire(90 * M);
	const wakes = h.messages.filter(x => x.o?.triggerTurn);
	assert.equal(wakes.length, 2);
	assert.match(wakes[0].m.content, /^Check \(1 open wait\):\n- Subagent r1 \(worker\): no news for 30 min/);  // brook 11-11 (via 4u): "one shared check" for all waits: quiet checks now arrive as one 'phi-check' message from shared/check-clock.ts.
	assert.match(wakes[1].m.content, /used up: pick the next one \(background check minutes=N/);
	assert.deepEqual(h.delays(), []);
	h.bus.emit("subagent:async-complete", { id: "r1", sessionId: "s1" });
	assert.equal(h.messages.filter(x => x.o?.triggerTurn).length, 2, "upstream's completion notice is the one end wake");
});
