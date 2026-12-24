// @area chat @speed commit
// 2026-12-25 (milestone 5): pi-x has its own talk mode, open-question list and presence rule. While phi still sends through
// its own copies, both run in one Pi process on the same state: what one queues or registers, the other must see.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
process.env.PHI_HOME = mkdtempSync(join(tmpdir(), "pix-talk-"));
const talk = await import("../../plugins/shared/talk.ts");
const { talkQueued } = await import("../../plugins/shared/talk.ts");
const { talkVia } = await import("../../plugins/shared/talk-send.ts");
const { openQuestions, trackQuestion } = await import("../../plugins/shared/open-questions.ts");
const { brookOnline, markBrookMessage } = await import("../../plugins/shared/presence.ts");
const { default: chat } = await import("../../plugins/chat/index.ts");
const phi = { talk: await import("../../plugins/core/talk.ts"), questions: await import("../../plugins/core/question-events.ts"), presence: await import("../../plugins/core/ask-timeout.ts") };

test("plain Pi: /talk holds a message, talk_queue lists it, /talk again delivers it", async () => {
	const sent = [], commands = {}, tools = {}, notes = [];
	const pi = { events: { on() {}, emit() {} }, on() {}, registerTool: t => { tools[t.name] = t; }, registerCommand: (n, c) => { commands[n] = c; }, registerMessageRenderer() {}, sendMessage: m => { sent.push(m); } };
	chat(pi);
	const ctx = { ui: { notify: t => notes.push(t), setStatus() {} } };
	await commands.talk.handler("", ctx);
	talkVia(pi)({ customType: "phi-chat", content: "PR is green", display: true }, { triggerTurn: true });
	assert.equal(sent.length, 0);
	assert.match((await tools.talk_queue.execute("1", { action: "list" })).content[0].text, /chat: PR is green/);
	await commands.talk.handler("", ctx);
	assert.equal(sent.length, 1);
	assert.match(sent[0].content, /PR is green/);
	assert.match(notes.join(" "), /Talk on.*Talk off: 1 waiting message delivered/);
});

test("phi's copies and ours share one state in the process", () => {
	const got = [];
	talk.loadTalk("s", m => got.push(m)); talk.setTalk(true);
	phi.talk.talkSend(m => got.push(m), { customType: "phi-foryou-input", content: "from phi" });
	talk.talkSend(m => got.push(m), { customType: "phi-chat", content: "from pi-x" });
	assert.equal(got.length, 0);
	assert.equal(talkQueued(), 2);
	assert.equal(talk.talkQueueText(), "queue 2");
	assert.equal(phi.talk.talkQueueText(), "queue 2");
	assert.equal(talk.setTalk(false).delivered, 2);
	assert.equal(phi.talk.talkOn(), false);
	let stopped = 0;
	const drop = trackQuestion({ id: "q", session: "s", question: "Ship?", options: [], answer() {}, cancel: () => { stopped++; } });
	assert.equal(phi.questions.openQuestions("s").length, 1);
	assert.equal(phi.questions.cancelQuestions("s"), 1);
	assert.equal(stopped, 1, "phi's Stop reaches our picker");
	drop();
	assert.equal(openQuestions().length, 0);
	markBrookMessage(Date.now() - 31 * 60_000);
	assert.equal(brookOnline(), false);
	phi.presence.markBrookMessage();
	assert.equal(brookOnline(), true, "a phone message counts here too");
});
