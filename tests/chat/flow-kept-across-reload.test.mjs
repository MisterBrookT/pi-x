// @area chat @speed pr
// tools 2026-12-26: 5 of 223 chat messages were in the chat log but never in the receiver's session: chat deletes its inbox file,
// the message waits in Pi's queue for the running turn, and cutting that turn (an update's reload, Esc) empties the queue.
// "Exactly once, by note id, order kept." Job and subagent results go the same way. Real Pi sessions; only replies are scripted.
import "../account/phi-host.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
process.env.PHI_HOME = mkdtempSync(join(tmpdir(), "kept-home-"));
delete process.env.PI_SUBAGENT_CHILD; delete process.env.PI_SUBAGENT_PARENT_SESSION; delete process.env.PHI_CHAT_OFF;
const { SessionManager } = await import("@earendil-works/pi-coding-agent");
const { piSession, say } = await import("../helpers/pi-session.mjs");
const { default: chat } = await import("../../plugins/chat/index.ts");
const { send } = await import("../../plugins/chat/chat.ts");
const { talkVia } = await import("../../plugins/shared/talk-send.ts");
const pause = ms => new Promise(r => setTimeout(r, ms));
const arrived = sm => sm.getEntries().filter(e => e.type === "custom_message" && /^(phi-chat|phi-background)$/.test(e.customType)).map(e => e.details.text ?? e.details.id);

/** A session whose turn runs until it is cut; `job` sends a job result as the job plugin does. */
async function busySession(t) {
	const root = process.env.PHI_CHAT_DIR = mkdtempSync(join(tmpdir(), "kept-chat-")), dir = mkdtempSync(join(tmpdir(), "kept-session-"));
	let api, hold = true;
	const open = (sessionManager, resume) => piSession(t, () => hold ? new Promise(() => {}) : say("ok"), { sessionManager, resume, mode: "tui", extensions: [chat, pi => { api = pi; }] });
	const sm = SessionManager.create(dir, dir);
	const h = await open(sm);
	h.session.prompt("work").catch(() => {}); await h.until(() => h.requests.length === 1);
	const name = h.session.sessionName ?? sm.getSessionName();
	const say2 = async (...texts) => { for (const x of texts) send("tools", name, x, root); await pause(300); };
	const job = id => talkVia(api)({ customType: "phi-background", content: `Job ${id}: done`, display: true, details: { id } }, { triggerTurn: true, deliverAs: "followUp" });
	// What Pi's terminal does on ctx.abort() and on Esc: empty the queue, then stop the turn.
	const cut = async () => { h.session.clearQueue(); await h.session.abort(); };
	/** The process ends and a new one opens the same session file. */
	const restart = async () => {
		await h.session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" }); h.session.dispose();
		hold = false;
		const sm2 = SessionManager.open(sm.getSessionFile(), dir);
		return { sm: sm2, h: await open(sm2, true) };
	};
	return { h, sm, say: say2, job, cut, restart, go: () => { hold = false; } };
}

test("messages waiting for the turn when it is cut are in the session once, in order", { timeout: 30_000 }, async t => {
	const s = await busySession(t);
	await s.say("one", "two"); s.job("7");
	assert.deepEqual(arrived(s.sm), [], "they wait in Pi's queue");
	await s.cut(); await pause(100);
	assert.deepEqual(arrived(s.sm), ["one", "two", "7"]);
	assert.equal(s.h.requests.length, 1, "Esc stays a stop: no turn starts by itself");
	s.go(); await s.h.session.prompt("on"); await pause(100);
	assert.deepEqual(arrived(s.sm), ["one", "two", "7"], "not sent again");
});

test("a process that ends before Pi saved them: the next one delivers them once, before newer mail", { timeout: 30_000 }, async t => {
	const s = await busySession(t);
	await s.say("one", "two"); s.job("7");
	const next = await s.restart();
	await next.h.until(() => next.h.settledCount() > 0); await pause(100);
	assert.deepEqual(arrived(next.sm), ["one", "two", "7"]);
	assert.ok(next.h.requests.length >= 1, "they start a turn, as when they were sent");
});

test("a turn that ends normally delivers them once", { timeout: 30_000 }, async t => {
	const s = await busySession(t);
	await s.cut(); s.go(); await s.say("late");
	await s.h.until(() => s.h.settledCount() > 1); await pause(100);
	assert.deepEqual(arrived(s.sm), ["late"]);
});
