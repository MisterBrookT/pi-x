// @area health @speed fast
// brook 11-10 "do them all" (flaky tests): run from inside a Pi subagent, PI_SUBAGENT_CHILD=1 leaked in and the plugin
// under test acted as a child (health lets children through; subagents registers no subagent tool), so these failed
// whenever the suite ran from a worker. This file tests a top-level session: clear it before any plugin loads.
delete process.env.PI_SUBAGENT_CHILD;
import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";
import { mkdtempSync } from "node:fs";
process.env.PIX_HOME = mkdtempSync("/tmp/health-remote-home-"); // never touch the real ~/.pix override file
import { goalSession, say } from "./helpers/goal-session.mjs";
const jiti = createJiti(import.meta.url);
const { default: health } = await jiti.import("../plugins/health/index.ts");
const { fileOverrides, fileWarned } = await jiti.import("../plugins/health/rules.ts");
// Fixed hours, not the user's knobs.json (rules.ts lost its `defaults` export when settings moved to knobs, b175e43).
const defaults = { warnAt: "18:00", restFrom: "20:00", restUntil: "07:00", overrideMinutes: 30 };

// The phone/iPad path: plugins/remote delivers prompts with pi.sendUserMessage (idle, steer or followUp),
// which Pi runs through the same "input" event with source "extension". Real Pi runtime, no mocks of it.
// A weekday: since 8de8040 (brook 11-09) rest has no rule on weekends, and 2026-11-07 is a Saturday.
const at = (h, m = 0) => new Date(2026, 10, 9, h, m);
// Work late is shared by all sessions (brook 11-10), so each test gets its own store; sessions inside a test share it.
const rest = (clock) => { const dir = clock.dir ??= mkdtempSync("/tmp/health-remote-ov-"); return (pi) => health(pi, { now: () => clock.d, config: () => defaults, log: () => {}, overrides: fileOverrides(dir + "/o.json"), warned: fileWarned(dir + "/w.json") }); };
const warnings = (h) => h.session.messages.filter((m) => m.customType === "pix-health").map((m) => String(m.content));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// brook 11-19 "after 6pm, each hour, if I send something, it shows a warning, only to me": the phone prompt reaches
// the model; the first one in a clock hour (across sessions) shows one display-only warning that the model never sees.
test("phone prompt in the evening reaches the model and warns once per hour across sessions", async (t) => {
	const clock = { d: at(21, 5) };
	const a = await goalSession(t, () => say("ok"), { tools: [], extensions: [rest(clock)] });
	const b = await goalSession(t, () => say("ok"), { tools: [], extensions: [rest(clock)] });
	await a.session.sendUserMessage("hello from the phone");
	await a.until(() => a.requests.length >= 1);
	assert.deepEqual(warnings(a), ["It's 21:05, past 18:00. Time to wrap up."]);
	assert.doesNotMatch(JSON.stringify(a.requests), /wrap up/, "the model never sees it");
	await b.session.sendUserMessage("hello from the phone");
	await b.until(() => b.requests.length >= 1);
	assert.equal(warnings(b).length, 0, "same hour in another session: no repeat");
	clock.d = at(22, 0);
	await b.session.sendUserMessage("later");
	await b.until(() => b.requests.length >= 2);
	assert.equal(warnings(b).length, 1, "next hour warns again");
});

test("phone steer and follow-up at 20:01 still reach the model", async (t) => {
	const clock = { d: at(17, 59) };
	let release;
	const gate = new Promise((r) => (release = r));
	const h = await goalSession(t, async ({ index }) => { if (index === 0) await gate; return say("done"); }, { tools: [], extensions: [rest(clock)] });
	const first = h.session.prompt("start before 18:00");
	await h.until(() => h.requests.length === 1);
	clock.d = at(20, 1);
	await h.session.sendUserMessage("steer from the phone", { deliverAs: "steer" });
	await h.session.sendUserMessage("follow-up from the phone", { deliverAs: "followUp" });
	release(); await first; await wait(50);
	await h.until(() => /follow-up from the phone/.test(JSON.stringify(h.requests)));
	assert.match(JSON.stringify(h.requests), /steer from the phone/);
});
