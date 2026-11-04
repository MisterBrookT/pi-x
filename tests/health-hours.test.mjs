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
test("rest blocks all of brook's text; only slash commands and agent-to-agent text pass", () => {
	for (const t of ["please fix the relay bug", "good night, how was your day?", "帮我改一下论文", "ok"]) assert.equal(R.isBlockedText(t), true, t);
	assert.equal(R.isBlockedText("/jobs"), false);
	assert.equal(R.isBlockedText("[For you: brook tapped Do] fix the deploy"), false);
	assert.equal(R.isBlockedText("[chat from pix-bell] deploy done"), false);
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
	e = at(20, 1);
	assert.equal(g.h.input({ text: "fix the bug", source: "interactive" }, g.ctx).action, "handled");
	assert.match(g.sent.at(-1), /rest time/);
	assert.equal(g.h.input({ text: "how are you", source: "interactive" }, g.ctx).action, "handled");
	assert.equal(g.h.input({ text: "[chat from for-you] job done", source: "extension" }, g.ctx).action, "continue");
	assert.equal(g.h.input({ text: "override: deadline", source: "extension" }, g.ctx).action, "handled");
	assert.deepEqual(logs[0], { session: "s1", reason: "deadline", minutes: 60, source: "extension" });
	assert.equal(g.status.get("pix-health"), "Override until 21:01");
	assert.equal(g.h.input({ text: "fix the bug", source: "interactive" }, g.ctx).action, "continue");
	e = at(21, 2);
	assert.equal(g.h.input({ text: "fix the bug", source: "interactive" }, g.ctx).action, "handled");
	g.h.session_shutdown();
});

test("hard block: tool calls of a brook turn stop at 20:00 and pass with override; agent-to-agent turns run", () => {
	let d = at(19, 50); const f = fakePi();
	health(f.pi, { now: () => d, config: () => c, log: () => {} });
	f.h.session_start({}, f.ctx);
	assert.equal(f.h.input({ text: "fix the bug", source: "interactive" }, f.ctx).action, "continue");
	assert.equal(f.h.tool_call({ toolName: "bash" }), undefined, "before 20:00 his turn works");
	d = at(20, 1);
	assert.equal(f.h.tool_call({ toolName: "bash" }).block, true, "his turn still running at 20:01 is stopped");
	f.h.agent_end({});
	assert.equal(f.h.tool_call({ toolName: "bash" }), undefined, "a turn woken by another session or a job runs");
	assert.equal(f.h.input({ text: "override: deadline", source: "interactive" }, f.ctx).action, "handled");
	assert.equal(f.h.input({ text: "fix the bug", source: "interactive" }, f.ctx).action, "continue");
	assert.equal(f.h.tool_call({ toolName: "bash" }), undefined, "unblocked after override");
	f.h.session_shutdown();
});
