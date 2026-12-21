// @area ui-mac @speed commit
// @passes-on-base fixture labels only (brook 12-03 waits drop the quoted message); same behaviour checked
// brook 11-09 (Otty sidebar "Continue" list): "sidebar cannot show they are working". Phi sends OSC 7501 program
// status from the same liveLine as the spinner row: working + that text while a turn, a wait or workers run; blocked
// (question) while a question waits for brook; idle otherwise. Only on change, and Phi is the only sender (Pi's own
// reporter calls are dropped).
import test from "node:test";
import assert from "node:assert/strict";
import { formatProgramStatus } from "@earendil-works/pi-tui";
import { ownProgramStatus } from "../../plugins/terminal-support/program-status.ts";
import { liveActivity } from "../../plugins/core/live-line.ts";

const osc = (state, extra = "") => `\x1b]7501;state=${state}:app=pi${extra}\x1b\\`;
const msg = t => `:msg=${Buffer.from(t).toString("base64")}`;
const sub = { agent: "worker", task: "x", running: true };

test("OSC 7501: idle -> working -> waiting -> workers -> blocked -> idle, on change only, one sender", () => {
	const out = [];
	const terminal = { setProgramStatus: s => out.push(formatProgramStatus(s)) };
	const own = ownProgramStatus(terminal);
	assert.equal(ownProgramStatus(terminal), own, "installed once");
	const steps = [
		[{ busy: false, screen: [] }, osc("idle")],
		[{ busy: true, screen: [] }, osc("working", msg("Thinking..."))],
		[{ busy: false, screen: [{ kind: "status", status: { text: "Waiting on phi", kind: "wait" } }] }, osc("working", msg("Waiting on phi"))],
		[{ busy: false, screen: [{ kind: "subagents", subagents: [sub, sub] }] }, osc("working", msg("2 workers running"))],
		[{ busy: true, question: "q1", screen: [] }, "\x1b]7501;state=blocked:app=pi:kind=question\x1b\\"],
		[{ busy: false, screen: [] }, osc("idle")],
	];
	for (const [s, want] of steps) {
		own.report(s, liveActivity); own.report(s, liveActivity);
		assert.equal(out.at(-1), want);
		if (s.question === undefined) { const line = liveActivity(s); if (line) assert.ok(want.includes(msg(line)), "same text as the spinner row"); }
	}
	assert.equal(out.length, steps.length, "no duplicates");
	terminal.setProgramStatus({ state: "done", app: "pi", message: "Pi's own" });
	assert.equal(out.length, steps.length, "Pi's built-in reporter does not send");
});

// brook 11-09: "pass Pi's error state through our one sender (error = red, first line of the error); done stays idle".
test("OSC 7501: Pi's error passes through (first line) and stays until the next turn; Pi's done stays idle", () => {
	const out = [];
	const terminal = { setProgramStatus: s => out.push(formatProgramStatus(s)) };
	const own = ownProgramStatus(terminal);
	own.report({ busy: true, screen: [] });
	terminal.setProgramStatus({ state: "error", app: "pi", message: "429 rate limited\nretry later" });
	assert.equal(out.at(-1), `\x1b]7501;state=error:app=pi${msg("429 rate limited")}\x1b\\`);
	own.report({ busy: false, screen: [] });
	assert.equal(out.at(-1), `\x1b]7501;state=error:app=pi${msg("429 rate limited")}\x1b\\`, "idle after an error keeps the error");
	terminal.setProgramStatus({ state: "done", app: "pi" });
	assert.ok(!out.at(-1).includes("state=done"), "done is never sent");
	own.report({ busy: true, screen: [] });
	assert.equal(out.at(-1), osc("working", msg("Thinking...")), "next turn clears the error");
	own.report({ busy: false, screen: [] });
	assert.equal(out.at(-1), osc("idle"));
});
