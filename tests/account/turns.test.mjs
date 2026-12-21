// @area health @speed commit
// Real Pi extension shape: before_agent_start tags the run, every assistant turn_end is recorded with that tag.
import "./phi-host.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
process.env.PHI_HOME = mkdtempSync(join(tmpdir(), "usage-plugin-"));
const { default: usage } = await import("../../plugins/account/turns.ts");

test("each turn of a run carries the trigger that started it, and a new run resets the turn index", () => {
	const h = {}, out = [];
	usage({ on: (n, f) => (h[n] = f), getSessionName: () => "phi" }, { write: r => out.push(r) });
	const ctx = { sessionManager: { getSessionId: () => "sid" } };
	const a = { role: "assistant", provider: "x", model: "m", stopReason: "stop", usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { total: 0 } } };
	h.before_agent_start({ messageType: "custom", message: { customType: "phi-chat-check" } });
	h.turn_end({ message: a }, ctx); h.turn_end({ message: a }, ctx); h.turn_end({ message: { role: "user" } }, ctx);
	h.input({ source: "interactive", text: "hi" });
	h.before_agent_start({ messageType: "user", prompt: "hi" });
	h.turn_end({ message: a }, ctx);
	assert.deepEqual(out.map(r => [r.trigger, r.turn, r.session]), [["wait-check", 0, "phi"], ["wait-check", 1, "phi"], ["user", 0, "phi"]]);
});

test("a write failure never breaks the turn", () => {
	const h = {};
	usage({ on: (n, f) => (h[n] = f) }, { write: () => { throw new Error("disk full"); } });
	h.before_agent_start({ messageType: "user", prompt: "x" });
	assert.doesNotThrow(() => h.turn_end({ message: { role: "assistant", provider: "x", model: "m" } }, {}));
});
