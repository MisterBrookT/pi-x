// @area health @speed commit
// brook 11-10 "do them all" (flaky tests): run from inside a Pi subagent, PI_SUBAGENT_CHILD=1 leaked in and the plugin
// under test acted as a child (health lets children through; subagents registers no subagent tool), so these failed
// whenever the suite ran from a worker. This file tests a top-level session: clear it before any plugin loads.
delete process.env.PI_SUBAGENT_CHILD;
import test from "node:test";
import assert from "node:assert/strict";
import { createJiti } from "jiti";
import { mkdtempSync as tmpHome } from "node:fs";
process.env.PHI_HOME = tmpHome("/tmp/health-home-"); // never touch the real ~/.phi override file
const jiti = createJiti(import.meta.url);
const { host } = await jiti.import("../../plugins/health/host.ts");
const R = await jiti.import("../../plugins/health/rules.ts");
const { default: health, healthStatus } = await jiti.import("../../plugins/health/index.ts");
const c = R.loadConfig(), at = (h, m = 0) => new Date(2026, 10, 4, h, m); // a Wednesday (weekends are free since 11-08)

// brook 11-19: one concept, the evening (18:00-07:00 by default); it crosses midnight, on weekdays.
test("evening window crosses midnight, on weekdays", () => {
	assert.equal(R.isEvening(at(17, 59), c), false);
	assert.equal(R.isEvening(at(18), c), true);
	assert.equal(R.isEvening(at(2), c), true);
	assert.equal(R.isEvening(at(6, 59), c), true);
	assert.equal(R.isEvening(at(7), c), false);
	for (const k of ["isRest", "isWarnTime", "restReply", "isBlockedText", "OLD_FORM"]) assert.equal(R[k], undefined, `${k} is gone`);
});
test("brook 11-09 'these all should be in one place': health hours come only from knobs.json", async () => {
	const { setKnobs } = await import("../helpers/knobs-file.mjs");
	assert.deepEqual(R.loadConfig(), { evening: ["18:00", "07:00"], days: [1, 2, 3, 4, 5] });
	setKnobs({ health: { evening: { from: "19:00", until: "06:30" }, days: ["Mon", "Tue", "Wed", "Thu"] } });
	// The plugin reads the file itself, with no Phi host (brook 2026-12-25: pi-x works without phi).
	const f = fakePi(); let d = at(18, 30);
	const { tick } = health(f.pi, { now: () => d, log: () => {}, warned: memWarned() });
	f.h.session_start({}, f.ctx); assert.equal(f.status.get("phi-health"), undefined, "18:30 is before the file's evening");
	d = at(19); tick(); assert.equal(f.status.get("phi-health"), "☾");
	f.h.session_shutdown();
	setKnobs(undefined);
});
test("only brook's own text warns; slash commands and agent-to-agent text never do", () => {
	for (const t of ["please fix the relay bug", "帮我改一下论文", "ok"]) assert.equal(R.isBrookText(t), true, t);
	assert.equal(R.isBrookText("/goal"), false);
	assert.equal(R.isBrookText("[4u: brook tapped Do] fix the deploy"), false);
	assert.equal(R.isBrookText("[chat from phi-bell] deploy done"), false);
});
// brook 11-19: the status row is one evening line; brook 12-16: one moon in the footer; empty outside the evening. brook 11-20: no work late.
test("status row text: evening", () => {
	assert.equal(healthStatus(at(12), c), "");
	assert.equal(healthStatus(at(18, 35), c), "☾");
	assert.equal(healthStatus(at(23), c), "☾");
});

let fakeN = 0;
const memWarned = () => { let k = ""; return { last: () => k, mark: x => { k = x; } }; };
function fakePi() {
	const id = `id-${++fakeN}`;
	const h = {}, sent = [], status = new Map();
	const pi = { registerMessageRenderer() {}, on: (e, f) => (h[e] = f), sendMessage: m => sent.push(m.content), getSessionName: () => "s1" };
	const ctx = { ui: { setStatus: (k, v) => status.set(k, v) }, sessionManager: { getSessionId: () => id } };
	return { pi, h, sent, status, ctx };
}
const say = (f, text, source = "interactive") => f.h.input({ text, source }, f.ctx).action;

// brook 11-19 "after 6pm, each hour, if I send something, it shows a warning, only to me": nothing is blocked;
// the first message in each clock hour from 18:00 to 07:00 shows one warning, shared across sessions. No timed tick message.
test("evening: nothing is blocked; one warning per clock hour across sessions", () => {
	let d = at(17, 59); const warned = memWarned();
	const a = fakePi(), b = fakePi();
	const { tick } = health(a.pi, { now: () => d, config: () => c, log: () => {}, warned });
	health(b.pi, { now: () => d, config: () => c, log: () => {}, warned });
	a.h.session_start({}, a.ctx); b.h.session_start({}, b.ctx);
	assert.equal(say(a, "fix the bug"), "continue"); assert.equal(a.sent.length, 0, "no warning before 18:00");
	d = at(18); tick(); assert.equal(a.sent.length, 0, "no tick message");
	assert.equal(a.status.get("phi-health"), "☾", "status row stays");
	d = at(21, 5);
	assert.equal(say(a, "fix the bug"), "continue");
	assert.deepEqual(a.sent, ["It's 21:05, evening. Time to wrap up."]);
	assert.equal(say(b, "hello"), "continue"); assert.equal(b.sent.length, 0, "same hour, other session: no repeat");
	assert.equal(say(a, "[chat from x] done", "extension"), "continue");
	d = at(22, 1); assert.equal(say(b, "/goal"), "continue"); assert.equal(b.sent.length, 0, "slash command never warns");
	assert.equal(say(b, "more"), "continue"); assert.match(b.sent[0], /22:01/);
	d = new Date(2026, 10, 5, 6, 30); assert.equal(say(a, "x"), "continue"); assert.equal(a.sent.length, 2, "early hours still warn");
	d = new Date(2026, 10, 5, 7, 0); assert.equal(say(a, "x"), "continue"); assert.equal(a.sent.length, 2, "evening over");
	a.h.session_shutdown(); b.h.session_shutdown();
});

test("no tool calls are ever blocked (brook 11-08)", () => {
	const f = fakePi();
	health(f.pi, { now: () => at(22), config: () => c, log: () => {} });
	f.h.session_start({}, f.ctx);
	assert.equal(f.h.tool_call, undefined, "no tool_call hook");
});

// brook 11-20: the warned hour lives in phi.db kv, shared by every process.
test("the last warned hour is kept in phi.db, shared by every store", async () => {
	const { mkdtempSync } = await import("node:fs"); process.env.PHI_HOME = mkdtempSync("/tmp/health-warn-");
	host().warned.mark("2026-11-4-21");
	assert.equal(host().warned.last(), "2026-11-4-21");
});

test('weekend evenings are free, weekday evenings count (brook 11-09 "no rule on weekends")', () => {
	const c = { evening: ["20:00", "07:00"] };
	const t = (y, mo, d, h) => new Date(y, mo - 1, d, h, 0);
	assert.equal(R.isEvening(t(2026, 11, 6, 22), c), true);   // Fri 22:00
	assert.equal(R.isEvening(t(2026, 11, 7, 0), c), true);    // Sat 00:00 (Friday night)
	assert.equal(R.isEvening(t(2026, 11, 8, 2), c), false);   // Sun 02:00 (Saturday night)
	assert.equal(R.isEvening(t(2026, 11, 7, 23), c), false);  // Sat 23:00
	assert.equal(R.isEvening(t(2026, 11, 8, 22), c), false);  // Sun 22:00
	assert.equal(R.isEvening(t(2026, 11, 9, 2), c), false);   // Mon 02:00 (Sunday night)
	assert.equal(R.isEvening(t(2026, 11, 10, 22), c), true);  // Tue 22:00
});

// brook 11-09 20:2x: "The reminder coming from the outer part, you shouldn't be influenced by it." A child session
// (spawned by a session) is never brook: its task prompt never warns.
test("a subagent child session's task prompt never warns", () => {
	const old = process.env.PI_SUBAGENT_CHILD; process.env.PI_SUBAGENT_CHILD = "1";
	try {
		const f = fakePi();
		health(f.pi, { now: () => at(22), config: () => c, log: () => {}, warned: memWarned() });
		f.h.session_start({}, f.ctx);
		assert.equal(say(f, "Repo /x. Fix the dog.", "rpc"), "continue");
		assert.equal(f.sent.length, 0, "no warning");
	} finally { if (old === undefined) delete process.env.PI_SUBAGENT_CHILD; else process.env.PI_SUBAGENT_CHILD = old; }
});

// brook 11-19: "Rest time until 07:00" still showed after the block went away. No user-visible health text says "rest".
test("no status row or note says 'rest', at any evening time", () => {
	const seen = [];
	for (const [h, m] of [[18, 0], [19, 35], [20, 0], [21, 5], [23, 59], [2, 0], [6, 59]]) {
		const d = at(h, m); seen.push(healthStatus(d, c), healthStatus(d, c, d.getTime() + 3600e3), R.warnText(d));
		const f = fakePi(); health(f.pi, { now: () => d, config: () => c, log: () => {}, warned: memWarned() });
		f.h.session_start({}, f.ctx); say(f, "fix"); say(f, "work late"); say(f, "override: x"); seen.push(...f.sent, ...f.status.values()); f.h.session_shutdown();
	}
	assert.ok(seen.filter(Boolean).length > 20);
	for (const t of seen) assert.doesNotMatch(String(t ?? ""), /\brest\b/i, t);
});
