// @area subagents @speed commit
// The rules of wake-after-restart.ts; tests/subagents/flow-survives-reload.test.mjs runs them through pi-subagents itself.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { wakeAfterRestart } from "../../plugins/subagents/wake-after-restart.ts";

const notice = (run = {}, more = "") => ({ customType: "subagent-notify", content: `Background task completed: **worker**\n\ndone${more}`, details: { runs: [{ status: "completed", ...run }] } });
/** The triggerTurn a message is sent with. */
function sent(message, { restarted = true, reasons = ["startup"], options = { triggerTurn: false } } = {}) {
	const start = []; let got;
	const send = wakeAfterRestart({ on: (_n, f) => start.push(f) }, restarted)((_m, o) => { got = o; });
	const branch = [{ type: "message", message: { role: "assistant", stopReason: "stop" } }];
	for (const reason of reasons) for (const f of start) f({ reason }, { sessionManager: { getBranch: () => branch } });
	send(message, options); return got?.triggerTurn;
}

test("a saved result asks for a turn after our own restart, not in a session opened later in the same process", () => {
	assert.equal(sent(notice()), true);
	assert.equal(sent(notice(), { restarted: false }), false);
	assert.equal(sent(notice(), { reasons: ["startup", "resume"] }), false);
	assert.equal(sent(notice({ status: "failed" })), true);
});

test("what pi-subagents keeps quiet for its own reason stays quiet, and other messages are not touched", () => {
	assert.equal(sent(notice({}, "\n\nParent action: The user stopped the parent turn.")), false, "held after Esc, or joins another wake");
	assert.equal(sent(notice({ scheduleOrigin: { id: "s" } })), false, "a quiet scheduled run that went well");
	assert.equal(sent(notice({ source: "foreground" })), false);
	assert.equal(sent({ customType: "other", content: "x" }), false);
	assert.equal(sent(notice(), { options: {} }), undefined, "no word about a turn");
});

test("pi-subagents still adds results found at a start without a turn; when this fails, wake-after-restart.ts can go", () => {
	const dir = new URL("../../node_modules/pi-subagents/bundle/", import.meta.url);
	assert.ok(readdirSync(dir).some(f => f.endsWith(".js") && readFileSync(new URL(f, dir), "utf8").includes("primeExistingResults({ triggerTurn: !recovering })")));
});
