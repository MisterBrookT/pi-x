// @area subagents @speed commit
// 2026-12-26: a subagent ended just before its session restarted; its result was saved once, but the parent never went on (3 of 3).
// pi-subagents hands out results found at a start with triggerTurn false. If its update drops that, wake-after-restart.ts can go.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { wakingEvents } from "../../plugins/subagents/wake-after-restart.ts";

const DONE = "subagent:async-complete", quiet = { runId: "r", triggerTurn: false };
const said = stopReason => ({ type: "message", message: { role: "assistant", stopReason } });
/** What pi-subagents' listeners get after a start with `reason`. */
function after({ restarted = false, reason = "startup", branch = [said("stop")], channel = DONE, data = quiet }) {
	const got = [], start = [];
	const events = wakingEvents({ events: { emit: (c, d) => got.push([c, d]), on: () => () => {} }, on: (_n, f) => start.push(f) }, restarted);
	const begin = (r, b) => start.forEach(f => f({ reason: r }, { sessionManager: { getBranch: () => b } }));
	begin(reason, branch); events.emit(channel, data);
	return { turn: got.at(-1)[1].triggerTurn, same: got.at(-1)[1] === data, begin, events, got };
}

test("a saved result starts a turn after our restart and after a reload", () => {
	assert.equal(after({ restarted: true }).turn, true);
	assert.equal(after({ reason: "reload" }).turn, true);
	assert.equal(after({ restarted: true, branch: [said("stop"), { type: "custom_message" }] }).turn, true, "notes after the answer do not matter");
});

test("it stays quiet in a session opened again later and after Esc, and nothing else is changed", () => {
	assert.equal(after({}).turn, false, "opened again");
	assert.equal(after({ reason: "resume" }).turn, false, "/resume");
	assert.equal(after({ restarted: true, branch: [said("aborted")] }).turn, false, "stopped with Esc");
	assert.ok(after({ restarted: true, data: { ...quiet, awaitedByWorkflow: true } }).same, "a workflow waits for it itself");
	assert.ok(after({ restarted: true, channel: "other" }).same);
	const s = after({ restarted: true }); s.begin("resume", [said("stop")]); s.events.emit(DONE, quiet);
	assert.equal(s.got.at(-1)[1].triggerTurn, false, "another session opened in the same process");
});

test("pi-subagents still hands out results found at a start without a turn", () => {
	const dir = new URL("../../node_modules/pi-subagents/bundle/", import.meta.url);
	assert.ok(readdirSync(dir).some(f => f.endsWith(".js") && readFileSync(new URL(f, dir), "utf8").includes("primeExistingResults({ triggerTurn: !recovering })")));
});
