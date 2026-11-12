// @area health @speed fast
// brook 11-10 "do them all" (flaky tests): run from inside a Pi subagent, PI_SUBAGENT_CHILD=1 leaked in and the plugin
// under test acted as a child (health lets children through; subagents registers no subagent tool), so these failed
// whenever the suite ran from a worker. This file tests a top-level session: clear it before any plugin loads.
delete process.env.PI_SUBAGENT_CHILD;
import test from "node:test";
import assert from "node:assert/strict";
import { createJiti } from "jiti";
import { mkdtempSync as tmpHome } from "node:fs";
process.env.PIX_HOME = tmpHome("/tmp/health-home-"); // never touch the real ~/.pix override file
const jiti = createJiti(import.meta.url);
const R = await jiti.import("../plugins/health/rules.ts");
const { default: health, healthStatus } = await jiti.import("../plugins/health/index.ts");
const c = R.loadConfig(), at = (h, m = 0) => new Date(2026, 10, 4, h, m); // a Wednesday (weekends are free since 11-08)

test("rest window crosses midnight, on weekdays", () => {
	assert.equal(R.isRest(at(19, 59), c), false);
	assert.equal(R.isRest(at(20), c), true);
	assert.equal(R.isRest(at(2), c), true);
	assert.equal(R.isRest(at(6, 59), c), true);
	assert.equal(R.isRest(at(7), c), false);
	assert.equal(R.isWarnTime(at(18), c) && !R.isWarnTime(at(17, 59), c) && !R.isWarnTime(at(21), c), true);
});
test("brook 11-09 'these all should be in one place': health hours come only from knobs.json", async () => {
	const { setKnobs } = await import("./helpers/knobs-file.mjs");
	assert.deepEqual(R.loadConfig(), { warnAt: "18:00", restFrom: "20:00", restUntil: "07:00", overrideMinutes: 30, restDays: [1, 2, 3, 4, 5] });
	setKnobs({ "health.rest": "22:00-06:30", "health.lateWorkMinutes": 30 });
	assert.deepEqual(R.loadConfig(), { warnAt: "18:00", restFrom: "22:00", restUntil: "06:30", overrideMinutes: 30, restDays: [1, 2, 3, 4, 5] });
	setKnobs(undefined);
});
test("rest blocks all of brook's text; only slash commands and agent-to-agent text pass", () => {
	for (const t of ["please fix the relay bug", "good night, how was your day?", "帮我改一下论文", "ok"]) assert.equal(R.isBlockedText(t), true, t);
	assert.equal(R.isBlockedText("/goal"), false);
	assert.equal(R.isBlockedText("[4u: brook tapped Do] fix the deploy"), false);
	assert.equal(R.isBlockedText("[chat from pix-bell] deploy done"), false);
	assert.equal(R.parseWorkLate("work late"), "work late"); // brook 11-11: no reason
	assert.equal(R.parseWorkLate("override: paper deadline"), "old");
	assert.equal(R.parseWorkLate("I will work late tonight"), undefined);
});
test("status row text: warning, rest, override", () => {
	assert.equal(healthStatus(at(12), c), "");
	// brook 11-09: "too complicated, like wrap up, rest at 20:00 ... should be simple, only 'rest in 1h25m'".
	assert.equal(healthStatus(at(18, 35), c), "rest in 1h25m");
	assert.equal(healthStatus(at(19, 35), c), "rest in 25m");
	assert.equal(healthStatus(at(23), c), "Rest time until 07:00");
	assert.equal(healthStatus(at(23), c, at(23, 45).getTime()), "Working late until 23:45");
});

let fakeN = 0;
function fakePi() {
  const id = `id-${++fakeN}`;
	const h = {}, sent = [], status = new Map();
	const pi = { on: (e, f) => (h[e] = f), sendMessage: m => sent.push(m.content), getSessionName: () => "s1" };
	const ctx = { ui: { setStatus: (k, v) => status.set(k, v) }, sessionManager: { getSessionId: () => id } };
	return { pi, h, sent, status, ctx };
}
test("plugin: one 18:00 warning per day, refusal at night, override unlocks and is logged", () => {
	let d = at(17, 59); const logs = [], f = fakePi();
	const { tick } = health(f.pi, { now: () => d, config: () => c, log: e => logs.push(e) });
	f.h.session_start({}, f.ctx); tick();
	assert.equal(f.sent.length, 0);
	d = at(18); tick(); d = at(18, 1); tick();
	assert.equal(f.sent.length, 1); assert.match(f.sent[0], /wrap up/i);
	assert.equal(f.status.get("pix-health"), "rest in 1h59m");
	d = new Date(2026, 10, 5, 18); tick(); assert.equal(f.sent.length, 2, "again the next day");
	f.h.session_shutdown();
	const g = fakePi(); let e = at(17, 59);
	health(g.pi, { now: () => e, config: () => c, log: x => logs.push(x) });
	g.h.session_start({}, g.ctx);
	assert.deepEqual(g.status.get("pix-health"), undefined);
	e = at(20, 1);
	assert.equal(g.h.input({ text: "fix the bug", source: "interactive" }, g.ctx).action, "handled");
	assert.match(g.sent.at(-1), /rest time/);
	assert.equal(g.h.input({ text: "how are you", source: "interactive" }, g.ctx).action, "handled");
	assert.equal(g.h.input({ text: "[chat from for-you] job done", source: "extension" }, g.ctx).action, "continue");
	assert.equal(g.h.input({ text: "work late", source: "extension" }, g.ctx).action, "handled");
	assert.deepEqual(logs[0], { session: "s1", reason: "work late", minutes: 60, source: "extension" }); // brook 11-12: work late = 1 h
	assert.equal(g.status.get("pix-health"), "Working late until 21:01");
	assert.equal(g.h.input({ text: "fix the bug", source: "interactive" }, g.ctx).action, "continue");
	e = at(21, 2);
	assert.equal(g.h.input({ text: "fix the bug", source: "interactive" }, g.ctx).action, "handled");
	g.h.session_shutdown();
});

test("rest blocks only brook's messages: no tool calls are ever blocked (brook 11-08)", () => {
	let d = at(22); const f = fakePi();
	health(f.pi, { now: () => d, config: () => c, log: () => {} });
	f.h.session_start({}, f.ctx);
	assert.equal(f.h.tool_call, undefined, "no tool_call hook");
});

test("override survives a plugin reload until it expires (brook 11-05)", async () => {
	const { mkdtempSync } = await import("node:fs"), store = R.fileOverrides(mkdtempSync("/tmp/health-ov-") + "/o.json");
	let d = at(20, 10);
	const a = fakePi();
	health(a.pi, { now: () => d, config: () => c, log: () => {}, overrides: store });
	a.h.session_start({}, a.ctx);
	assert.equal(a.h.input({ text: "work late", source: "interactive" }, a.ctx).action, "handled");
	a.h.session_shutdown();
	// Reload: a brand-new plugin instance in the same session.
	d = at(20, 30);
	const b = fakePi(); b.ctx.sessionManager.getSessionId = a.ctx.sessionManager.getSessionId; // same session, new plugin
	health(b.pi, { now: () => d, config: () => c, log: () => {}, overrides: store });
	b.h.session_start({}, b.ctx);
	assert.equal(b.status.get("pix-health"), "Working late until 21:10");
	assert.equal(b.h.input({ text: "fix the bug", source: "interactive" }, b.ctx).action, "continue", "still unlocked after reload");
	d = at(22, 11);
	assert.equal(b.h.input({ text: "fix the bug", source: "interactive" }, b.ctx).action, "handled", "expiry ends it");
	b.h.session_shutdown();
	const other = fakePi(); other.ctx.sessionManager.getSessionId = () => "other";
	health(other.pi, { now: () => at(22, 10), config: () => c, log: () => {}, overrides: store });
	other.h.session_start({}, other.ctx);
	assert.equal(other.h.input({ text: "x", source: "interactive" }, other.ctx).action, "handled", "another session stays locked");
	other.h.session_shutdown();
});

test('weekend nights are free, weekday nights rest (brook 11-09 "no rest rule on weekends")', () => {
	const c = { restFrom: "20:00", restUntil: "07:00", warnAt: "18:00" };
	const t = (y, mo, d, h) => new Date(y, mo - 1, d, h, 0);
	assert.equal(R.isRest(t(2026, 11, 6, 22), c), true);   // Fri 22:00
	assert.equal(R.isRest(t(2026, 11, 7, 0), c), true);    // Sat 00:00 (Friday night)
	assert.equal(R.isRest(t(2026, 11, 8, 2), c), false);   // Sun 02:00 (Saturday night)
	assert.equal(R.isRest(t(2026, 11, 7, 23), c), false);  // Sat 23:00
	assert.equal(R.isRest(t(2026, 11, 8, 22), c), false);  // Sun 22:00
	assert.equal(R.isRest(t(2026, 11, 9, 2), c), false);   // Mon 02:00 (Sunday night)
	assert.equal(R.isRest(t(2026, 11, 10, 22), c), true);  // Tue 22:00
});

// brook 11-09 20:2x: "The reminder coming from the outer part, you shouldn't be influenced by it." The rest guard
// blocked a subagent worker because it read the worker's task prompt as brook typing. A child session (spawned by a
// session) is never brook: it runs during rest.
test("rest never blocks a subagent child session's task prompt", () => {
	const old = process.env.PI_SUBAGENT_CHILD; process.env.PI_SUBAGENT_CHILD = "1";
	try {
		const f = fakePi();
		health(f.pi, { now: () => at(22), config: () => c, log: () => {} });
		f.h.session_start({}, f.ctx);
		const r = f.h.input({ text: "Repo /x. Fix the dog.", source: "rpc" }, f.ctx);
		assert.equal(r.action, "continue");
		assert.equal(f.sent.length, 0, "no rest reply");
	} finally { if (old === undefined) delete process.env.PI_SUBAGENT_CHILD; else process.env.PI_SUBAGENT_CHILD = old; }
});

test("work late counts for every session, not just the one that typed it (brook 11-10)", async () => {
	const { mkdtempSync } = await import("node:fs"), store = R.fileOverrides(mkdtempSync("/tmp/health-ov-") + "/o.json");
	const d = at(20, 10);
	const a = fakePi();
	health(a.pi, { now: () => d, config: () => c, log: () => {}, overrides: store });
	a.h.session_start({}, a.ctx);
	assert.equal(a.h.input({ text: "work late", source: "interactive" }, a.ctx).action, "handled");
	const b = fakePi(); b.ctx.sessionManager.getSessionId = () => "another-session";
	health(b.pi, { now: () => d, config: () => c, log: () => {}, overrides: store });
	b.h.session_start({}, b.ctx);
	assert.equal(b.status.get("pix-health"), "Working late until 21:10");
});
