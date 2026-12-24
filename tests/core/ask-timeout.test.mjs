// @area tools @speed commit
// brook, 2026-11-11 (via 4u), question rule, "simplest version, no knobs":
// - brook is online = he sent a message (any session, Mac or phone) in the last 30 min. Then a question waits for his click, with no timeout.
// - Offline: the first option is auto-picked at once, with no delay, and the session says plainly which option it picked.
// Agent-sent messages (chat, 4u batches, injections) do not count as brook.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
process.env.PHI_HOME = mkdtempSync(join(tmpdir(), "phi-presence-"));
import test from "node:test";
import assert from "node:assert/strict";
import { hostEvents } from "../helpers/host-events.mjs";
const { brookOnline, markBrookMessage, lastBrookMessage, BROOK_ONLINE_MIN, offlineNote } = await import("../../plugins/shared/presence.ts");
const { askQuestion } = await import("../../plugins/shared/ask-question.ts");
const { default: register } = await import("../../plugins/question/index.ts");

const plain = { fg: (_c, t) => t, bold: t => t };
const bus = () => hostEvents();  // Phi's host parts answer on the bus, as in a Phi session
const idleUi = (shown) => ({ mode: "tui", hasUI: true, ui: { notify: (m) => shown.push(m), custom: f => new Promise(res => { shown.push("picker"); f({ requestRender() {} }, plain, {}, res); setTimeout(() => res({ answer: "Wait", wasCustom: false, index: 2 }), 30); }) } });

test("the 30-min boundary: online at exactly 30 min, offline just after; no message ever = offline", () => {
	assert.equal(BROOK_ONLINE_MIN, 30);
	const t = 1_800_000_000_000;
	assert.equal(brookOnline(t, undefined), false);
	assert.equal(brookOnline(t, t - 30 * 60_000), true);
	assert.equal(brookOnline(t, t - 30 * 60_000 - 1), false);
	markBrookMessage(t);
	assert.equal(lastBrookMessage(), t, "one small file, shared by every session");
	assert.equal(brookOnline(t + 29 * 60_000), true);
	assert.equal(brookOnline(t + 31 * 60_000), false);
});

test("online: the question waits for brook's click (no timer)", async () => {
	markBrookMessage(Date.now());
	const shown = [];
	const r = await askQuestion(bus(), "q1", { question: "Ship?", options: [{ label: "Ship" }, { label: "Wait" }] }, idleUi(shown));
	assert.deepEqual(shown, ["picker"]);
	assert.equal(r.result.answer, "Wait"); assert.equal(r.offline, false);
});

test("offline: the first option is picked at once, no picker, and the session says which", async () => {
	markBrookMessage(Date.now() - 31 * 60_000);
	const shown = [], t0 = Date.now();
	const r = await askQuestion(bus(), "q2", { question: "Ship?", options: [{ label: "Ship" }, { label: "Wait" }] }, idleUi(shown));
	assert.ok(Date.now() - t0 < 20, "no delay");
	assert.equal(r.result.answer, "Ship"); assert.equal(r.offline, true);
	assert.deepEqual(shown, [offlineNote("Ship")]);
	assert.equal(offlineNote("Ship"), 'brook is offline (no message in 30 min): picked "Ship"');
	// The question tool tells the model plainly.
	let tool; register({ registerTool: x => { tool = x; }, on() {}, events: bus() });
	const out = await tool.execute("q3", { question: "Ship?", options: [{ label: "Ship" }, { label: "Wait" }] }, undefined, undefined, idleUi([]));
	assert.match(out.content[0].text, /brook is offline \(no message in 30 min\): picked "Ship"/);
	assert.match(tool.renderResult(out, {}, plain, {}).render(100).join(""), /offline.*Ship/);
	const many = await tool.execute("q4", { questions: [{ header: "A", question: "?", options: [{ label: "A1" }] }, { header: "B", question: "?", options: [{ label: "B1" }, { label: "B2" }] }] }, undefined, undefined, idleUi([]));
	assert.match(many.content[0].text, /offline[\s\S]*A: A1\nB: B1/);
});

test("only brook's own input counts: Mac typing marks, extension/agent input does not", async () => {
	const handlers = {};
	register({ registerTool() {}, on: (n, f) => { handlers[n] = f; }, events: bus() });
	markBrookMessage(1);
	handlers.input({ text: "[4u: batch]", source: "extension" });
	assert.equal(lastBrookMessage(), 1, "agent/injected input is not brook");
	handlers.input({ text: "[Phi reloaded mid-turn] Your previous turn was interrupted by a code reload.", source: "interactive" });
	assert.equal(lastBrookMessage(), 1, "2026-12-25: the resume text after a reload is not brook, or he reads as online all night");
	const before = Date.now();
	handlers.input({ text: "hi", source: "interactive" });
	assert.ok(lastBrookMessage() >= before);
});
