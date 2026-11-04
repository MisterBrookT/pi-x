import test from "node:test";
import assert from "node:assert/strict";
import { createJiti } from "jiti";
const jiti = createJiti(import.meta.url);
const R = await jiti.import("../plugins/health/rules.ts");
const { default: health, healthStatus } = await jiti.import("../plugins/health/index.ts");
const c = R.defaults, at = (h, m = 0) => new Date(2026, 10, 7, h, m); // a Saturday

test("rest window crosses midnight, every day including weekends", () => {
	assert.equal(R.isRest(at(19, 59), c), false);
	assert.equal(R.isRest(at(20), c), true);
	assert.equal(R.isRest(at(2), c), true);
	assert.equal(R.isRest(at(6, 59), c), true);
	assert.equal(R.isRest(at(7), c), false);
	assert.equal(R.isWarnTime(at(18), c) && !R.isWarnTime(at(17, 59), c) && !R.isWarnTime(at(21), c), true);
});
test("config file overrides defaults", async t => {
	const { writeFileSync, mkdtempSync } = await import("node:fs"), dir = mkdtempSync("/tmp/health-");
	writeFileSync(dir + "/h.json", JSON.stringify({ restFrom: "22:00", overrideMinutes: 30 }));
	assert.deepEqual(R.loadConfig(dir + "/h.json"), { ...c, restFrom: "22:00", overrideMinutes: 30 });
	assert.deepEqual(R.loadConfig(dir + "/missing.json"), c);
});
test("work requests are refused; personal chat, slash commands, For you and session messages pass", () => {
	assert.equal(R.isWorkRequest("please fix the relay bug"), true);
	assert.equal(R.isWorkRequest("帮我改一下论文"), true);
	assert.equal(R.isWorkRequest("good night, how was your day?"), false);
	assert.equal(R.isWorkRequest("/jobs"), false);
	assert.equal(R.isWorkRequest("[For you: brook tapped Do] fix the deploy"), false);
	assert.equal(R.isWorkRequest("[chat from pix-bell] deploy done"), false);
	assert.equal(R.parseOverride("override: paper deadline"), "paper deadline");
	assert.equal(R.parseOverride("override:"), undefined);
});
test("status row text: warning, rest, override", () => {
	assert.equal(healthStatus(at(12), c), "");
	assert.equal(healthStatus(at(18, 30), c), "Wrap up, rest at 20:00");
	assert.equal(healthStatus(at(23), c), "Rest time until 07:00");
	assert.equal(healthStatus(at(23), c, at(23, 45).getTime()), "Override until 23:45");
});

function fakePi() {
	const h = {}, sent = [], status = new Map();
	const pi = { on: (e, f) => (h[e] = f), sendMessage: m => sent.push(m.content), getSessionName: () => "s1" };
	const ctx = { ui: { setStatus: (k, v) => status.set(k, v) }, sessionManager: { getSessionId: () => "id" } };
	return { pi, h, sent, status, ctx };
}
test("plugin: one 18:00 warning per day, refusal at night, override unlocks and is logged", () => {
	let d = at(17, 59); const logs = [], f = fakePi();
	const { tick } = health(f.pi, { now: () => d, config: () => c, log: e => logs.push(e) });
	f.h.session_start({}, f.ctx); tick();
	assert.equal(f.sent.length, 0);
	d = at(18); tick(); d = at(18, 1); tick();
	assert.equal(f.sent.length, 1); assert.match(f.sent[0], /wrap up/i);
	assert.equal(f.status.get("pix-health"), "Wrap up, rest at 20:00");
	d = new Date(2026, 10, 8, 18); tick(); assert.equal(f.sent.length, 2, "again the next day");
	f.h.session_shutdown();
	const g = fakePi(); let e = at(17, 59);
	health(g.pi, { now: () => e, config: () => c, log: x => logs.push(x) });
	g.h.session_start({}, g.ctx);
	assert.deepEqual(g.status.get("pix-health"), undefined);
	e = at(21);
	assert.equal(g.h.input({ text: "fix the bug", source: "interactive" }, g.ctx).action, "handled");
	assert.match(g.sent.at(-1), /rest time/);
	assert.equal(g.h.input({ text: "how are you", source: "interactive" }, g.ctx).action, "continue");
	assert.equal(g.h.input({ text: "[chat from for-you] job done", source: "extension" }, g.ctx).action, "continue");
	assert.equal(g.h.input({ text: "override: deadline", source: "extension" }, g.ctx).action, "handled");
	assert.deepEqual(logs[0], { session: "s1", reason: "deadline", minutes: 60, source: "extension" });
	assert.equal(g.status.get("pix-health"), "Override until 22:00");
	assert.equal(g.h.input({ text: "fix the bug", source: "interactive" }, g.ctx).action, "continue");
	e = at(22, 1);
	assert.equal(g.h.input({ text: "fix the bug", source: "interactive" }, g.ctx).action, "handled");
	g.h.session_shutdown();
});
