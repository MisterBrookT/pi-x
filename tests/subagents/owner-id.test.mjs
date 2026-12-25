// @area subagents @speed commit
// 2026-12-25: a result that finished just before its session restarted stayed on disk (seen once, not reproduced in 6 tries).
// Rule, with pi-subagents' own ownership code: a restarted Pi (same pid) gets a saved result only when it kept its owner id, so our
// restart hands the id on. If an update of pi-subagents changes the first line, shared/subagent-owner.ts can go.
import assert from "node:assert/strict";
import test from "node:test";
import { currentCompletionOwnerId } from "../../node_modules/pi-subagents/src/shared/completion-owner.js";
import { createResultDeliveryOwnership } from "../../node_modules/pi-subagents/src/runs/background/result-delivery-ownership.js";
import { passSubagentOwner, takeSubagentOwner } from "../../plugins/shared/subagent-owner.ts";

const KEY = Symbol.for("pi-subagents.completion-owner-id"), session = "/made-up/session.jsonl";
/** A helper finishes, then its session restarts on the same pid: memory is gone, the environment stays. Does it get the result? */
function afterRestart(handOver) {
	const kept = globalThis[KEY];
	try {
		delete globalThis[KEY];
		const starter = currentCompletionOwnerId(), env = {};
		if (handOver) passSubagentOwner(env);
		delete globalThis[KEY];
		takeSubagentOwner(env);
		const o = createResultDeliveryOwnership({ currentSessionId: session, completionOwnerId: currentCompletionOwnerId() });
		return o.owns(session, o.deliveryOwnerId(session, starter, { pid: process.pid }, undefined));
	} finally { if (kept === undefined) delete globalThis[KEY]; else globalThis[KEY] = kept; }
}

test("after a restart a saved subagent result is refused without the old owner id, and delivered with our hand-over", () => {
	assert.equal(afterRestart(false), false, "pi-subagents still refuses it");
	assert.equal(afterRestart(true), true, "delivered");
});
