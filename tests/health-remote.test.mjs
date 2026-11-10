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
const { fileOverrides } = await jiti.import("../plugins/health/rules.ts");
// Fixed hours, not the user's knobs.json (rules.ts lost its `defaults` export when settings moved to knobs, b175e43).
const defaults = { warnAt: "18:00", restFrom: "20:00", restUntil: "07:00", overrideMinutes: 30 };

// The phone/iPad path: plugins/remote delivers prompts with pi.sendUserMessage (idle, steer or followUp),
// which Pi runs through the same "input" event with source "extension". Real Pi runtime, no mocks of it.
// A weekday: since 8de8040 (brook 11-09) rest has no rule on weekends, and 2026-11-07 is a Saturday.
const at = (h, m = 0) => new Date(2026, 10, 9, h, m);
// Work late is shared by all sessions (brook 11-10), so each test gets its own store; sessions inside a test share it.
const rest = (clock) => { clock.store ??= fileOverrides(mkdtempSync("/tmp/health-remote-ov-") + "/o.json"); return (pi) => health(pi, { now: () => clock.d, config: () => defaults, log: () => {}, overrides: clock.store }); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test("phone prompt during rest is blocked before the model; work late in one session unlocks every session (brook 11-10)", async (t) => {
	const clock = { d: at(20, 1) };
	const a = await goalSession(t, () => say("ok"), { tools: [], extensions: [rest(clock)] });
	const b = await goalSession(t, () => say("ok"), { tools: [], extensions: [rest(clock)] });
	await a.session.sendUserMessage("hello from the phone"); // what remote deliver() does when idle
	await wait(50);
	assert.equal(a.requests.length, 0, "no model turn at 20:01");
	assert.ok(a.session.messages.some((m) => /rest time/i.test(JSON.stringify(m.content ?? ""))), "brook sees the rest reply");
	await a.session.sendUserMessage("override: phone test");
	await a.session.sendUserMessage("hello again");
	await a.until(() => a.requests.length >= 1);
	assert.equal(a.requests.length, 1, "override in session A lets the phone prompt reach the model");
	await b.session.sendUserMessage("hello from the phone");
	await b.until(() => b.requests.length >= 1);
	assert.equal(b.requests.length, 1, "session B is unlocked by A's work late too");
});

test("phone steer and follow-up while a turn runs at 20:01 are blocked too", async (t) => {
	const clock = { d: at(19, 59) };
	let release;
	const gate = new Promise((r) => (release = r));
	const h = await goalSession(t, async ({ index }) => { if (index === 0) await gate; return say("done"); }, { tools: [], extensions: [rest(clock)] });
	const first = h.session.prompt("start before 20:00");
	await h.until(() => h.requests.length === 1);
	clock.d = at(20, 1);
	await h.session.sendUserMessage("steer from the phone", { deliverAs: "steer" });
	await h.session.sendUserMessage("follow-up from the phone", { deliverAs: "followUp" });
	release(); await first; await wait(50);
	const text = JSON.stringify(h.requests);
	assert.equal(h.requests.length, 1, "neither queued phone message started another model call");
	assert.doesNotMatch(text, /from the phone/);
});
