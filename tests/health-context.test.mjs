// @area health @speed fast
// brook 11-09 23:4x: the rest guard "will ban me, instead of influencing your behavior":
// its replies are display-only for brook and never reach any session's model context.
import test from "node:test";
import assert from "node:assert/strict";
import { createJiti } from "jiti";
import { mkdtempSync } from "node:fs";
delete process.env.PI_SUBAGENT_CHILD; // the test may run inside a subagent
process.env.PIX_HOME = mkdtempSync("/tmp/health-home-");
const jiti = createJiti(import.meta.url);
const R = await jiti.import("../plugins/health/rules.ts");
const { default: health } = await jiti.import("../plugins/health/index.ts");
const c = R.loadConfig(), at = (h, m = 0) => new Date(2026, 10, 4, h, m);
const LEAK = /wrap up|work(ing)? late|07:00|20:00/i;

test("evening warnings and late-work notices are shown to brook but filtered from the model request", () => {
	const h = {}, sent = [];
	const pi = { on: (e, f) => (h[e] = f), sendMessage: m => sent.push({ role: "custom", ...m }), getSessionName: () => "s1" };
	const ctx = { ui: { setStatus() {}, notify() {} }, sessionManager: { getSessionId: () => "ctx-1" } };
	let d = at(23);
	health(pi, { now: () => d, config: () => c, log() {}, overrides: { load: () => 0, save() {} }, warned: { last: () => "", mark() {} } });
	h.session_start({}, ctx);
	assert.equal(h.input({ text: "fix the bug", source: "interactive" }, ctx).action, "continue", "the message still goes to the model");
	assert.equal(h.input({ text: "work late", source: "interactive" }, ctx).action, "handled");
	const shown = sent.map(m => m.content).join("\n");
	assert.match(shown, /wrap up/i); assert.match(shown, /late/i);
	assert.ok(sent.every(m => m.display), "brook still sees them");
	assert.equal(typeof h.context, "function", "a context hook filters health messages");
	const messages = [{ role: "user", content: "hi" }, ...sent];
	const out = h.context({ messages }, ctx)?.messages ?? messages;
	assert.equal(out.length, 1);
	assert.doesNotMatch(JSON.stringify(out), LEAK);
});

test("compaction summaries never see display-only messages either (11-10: the summary kept quoting the rest guard)", () => {
	const h = {};
	health({ on: (e, f) => (h[e] = f), sendMessage() {}, getSessionName: () => "s1" }, { now: () => at(12), config: () => c, log() {}, overrides: { load: () => 0, save() {} } });
	assert.equal(typeof h.session_before_compact, "function", "a compaction hook strips them");
	const keep = { role: "user", content: "fix the bug" }, guard = { role: "custom", customType: "pix-health", content: "Rest time 20:00-07:00", display: true };
	const preparation = { messagesToSummarize: [keep, guard], turnPrefixMessages: [guard] };
	h.session_before_compact({ preparation });
	assert.deepEqual(preparation.messagesToSummarize, [keep]);
	assert.deepEqual(preparation.turnPrefixMessages, []);
});
