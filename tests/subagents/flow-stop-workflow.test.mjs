// @area job/subagents @speed commit
// brook 12-20 (subagent-friction 3): "stop or close on that resumed async workflow both return 'Interrupt is unsupported
// ... use stop instead', so the duplicate can't be stopped. Make stop work on a resumed run."
// Phi's stop asks upstream to interrupt (a single run pauses and steer continues it); upstream refuses interrupt for a
// workflow, so stop and close fall back to upstream's stop for it.
import test from "node:test";
import assert from "node:assert/strict";
import { simplifySubagent } from "../../plugins/subagents/simple-subagent.ts";
import { tempKnobsHome } from "../helpers/knobs-file.mjs";
tempKnobsHome();

const ID = "d6628af8-0317-4c97-876c-009d17b45ae9";
function upstream() {
	const calls = [];
	const tool = { name: "subagent", label: "Subagent", description: "", parameters: {}, async execute(_id, p) {
		calls.push(p);
		// The real tool throws its logical errors (finalizeToolResult).
		if (p.action === "interrupt") throw new Error(`Interrupt is unsupported for async workflow ${ID}; use stop instead.`);
		if (p.action === "stop") return { content: [{ type: "text", text: `Stop requested for async workflow ${ID}.` }], details: { mode: "management", results: [] } };
		throw new Error(`unexpected ${p.action}`);
	} };
	return { calls, tool };
}

test("brook 12-20: stop on an async workflow stops it instead of failing on interrupt", async () => {
	const u = upstream(), wrapped = simplifySubagent(u.tool);
	const r = await wrapped.execute("t", { action: "stop", id: "d6628af8" }, undefined, () => {}, {});
	assert.ok(!r.isError, JSON.stringify(r));
	assert.match(r.content[0].text, /Stop requested/);
	assert.deepEqual(u.calls.map(c => c.action), ["interrupt", "stop"]);
	assert.equal(u.calls[1].id, "d6628af8");
});

test("brook 12-20: close on a running async workflow stops it and closes it", async () => {
	const u = upstream(), wrapped = simplifySubagent(u.tool, undefined, undefined, () => ({ id: ID, live: true }));
	const r = await wrapped.execute("t", { action: "close", id: "d6628af8" }, undefined, () => {}, {});
	assert.ok(!r.isError, JSON.stringify(r));
	assert.match(r.content[0].text, /Closed d6628af8.*stopped/);
	assert.deepEqual(u.calls.map(c => c.action), ["interrupt", "stop"]);
});
