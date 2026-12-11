// @area background/subagents @speed pr
// @passes-on-base repo split 3b (2026-12-10): personal-plugin cases moved to phi-personal; the base cases are unchanged
// brook 11-10: "yes. go ahead" (Phi cleanup): the async start message drops bg_wait; WeChat is read-only (no send code).
import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, readFileSync } from "node:fs";
import { createJiti } from "jiti";
const { formatAsyncStartedMessage: upstreamStarted } = await createJiti(import.meta.url).import("../../plugins/subagents/backend/src/runs/background/async-execution.js");
// pi-subagents 0.87: Phi rewrites upstream's start text in its own wrapper instead of patching it (phi arch step 3b).
const { quietStartText } = await import("../../plugins/subagents/simple-subagent.ts");
const formatAsyncStartedMessage = (headline, interactive) => quietStartText(upstreamStarted(headline, interactive));

test("async start message is short and never mentions bg_wait or blocking waits", () => {
	for (const interactive of [true, false]) {
		const msg = formatAsyncStartedMessage("Started.", interactive);
		assert.doesNotMatch(msg, /bg_wait|blocking/i, msg);
		assert.match(msg, /result will wake you/);
		assert.ok(msg.length < 200, msg);
	}
});

// brook 11-17 ("just remove that number ... we never endless spawning"): no "Run fan-out" line on a start.
test("start result has no Run fan-out line", () => {
  assert.equal(quietStartText("Run fan-out: 1/64 used, 63 remaining\nAsync: worker [x]"), "Async: worker [x]");
});
