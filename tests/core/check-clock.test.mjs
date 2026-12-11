// @area background/subagents @speed commit
// brook 11-11 (via 4u), design change: "one shared check" for all waits; goal: simpler and more elegant.
// "One check clock per session. The next check = the earliest time any open wait asked for. One wake-up covers all open
// waits (chats, subagents, bg jobs) in one message. Events still wake at once (a reply, finish, error or question),
// unchanged. Any job can pull the shared clock earlier (e.g. a 5 min launch check); none can push it later than another
// job's request. The status row shows one line, e.g. 'Waiting on 3 agents, phi · check 21:44'."
import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
process.env.PHI_HOME = mkdtempSync(join(tmpdir(), "phi-clock-"));
const jiti = createJiti(import.meta.url);
const C = await jiti.import("../../plugins/shared/check-clock.ts");
const T = await jiti.import("../../plugins/shared/tracker.ts");
const W = await jiti.import("../../plugins/chat/waiting.ts");
const { statusRowText } = await jiti.import("../../plugins/footer/status-text.ts");

const M = 60_000;
function fakeTimers() {
	const pending = new Map(); let id = 0;
	return { setTimeout(cb, d) { pending.set(++id, { cb, d }); return id; }, clearTimeout(i) { pending.delete(i); }, get delays() { return [...pending.values()].map(x => x.d); }, fire() { const [k, v] = pending.entries().next().value; pending.delete(k); v.cb(); } };
}
/** Fixture: 1 chat wait (phi), 1 subagent (r1), 1 bg job (1), on one clock. */
function fixture() {
	let now = 0;
	const timers = fakeTimers(), sent = [];
	const clock = C.createCheckClock({ timers, now: () => now, send: text => sent.push(text) });
	const tracker = T.createTracker(() => {});
	let chat = W.sentNote({ waits: [], notices: [] }, { to: "phi", at: 0, message: "fix the spinner" }, true);
	tracker.started("subagent", "r1", "worker", 0);
	tracker.started("background", "1", "rerun", 0);
	clock.source("jobs", { open: () => tracker.size(), cover: t => tracker.cover(t) });
	clock.source("chat", { open: () => W.openChatWaits(chat), cover: t => W.coverChecks(chat, t) });
	return { timers, sent, clock, tracker, at: t => { now = t; }, chat: () => chat, setChat: w => { chat = w; } };
}


test("an event still wakes at once and doesn't move the shared check", () => {
	const wakes = [], tracker = T.createTracker(w => wakes.push(w));
	tracker.started("background", "1", "rerun", 0); tracker.started("subagent", "r1", "worker", 0);
	tracker.ended("background", "1", "Job 1: completed");
	assert.equal(wakes.length, 1, "the end wakes at once");
	tracker.asked("subagent", "r1", "which branch?", 10 * M);
	assert.equal(wakes.length, 2, "a question wakes at once");
	let w = W.sentNote({ waits: [], notices: [] }, { to: "phi", at: 0 }, true);
	w = W.tick(w, new Map([["phi", "busy"]]), M);
	w = W.tick(w, new Map([["phi", "idle"]]), 2 * M);
	const r = W.tick(w, new Map([["phi", "idle"]]), 2 * M + W.IDLE_GRACE_MS);
	assert.match(r.wakes[0], /stopped working without replying/);
	assert.deepEqual(W.tick(w, new Map([["phi", "busy"]]), 31 * M).wakes, [], "quiet checks come from the shared clock, not the chat tick");
});