// @area chat @speed commit
// brook 11-11 (via 4u): "right now, while talk mode is on, incoming session messages and subagent notices don't reach
// the talking agent (or brook can't see them). Want: same as 4u's strip: queue incoming messages (chat from other
// sessions, subagent completions, 4u batches) instead of injecting them mid-talk; show a quiet 'queue N' count in the
// row above the input (Mac TUI and phone), only when N>0; give the agent a tool to list and read queued items on demand
// (talk_queue action list|read id), reading one does not remove the others; when talk mode ends, deliver all remaining
// queued items in one batch (one injected message listing them)."
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";
process.env.PHI_HOME = mkdtempSync(join(tmpdir(), "talkq-home-"));
process.env.PHI_CHAT_OFF = "1";
const jiti = createJiti(import.meta.url);
const T = await jiti.import("../../plugins/core/talk.ts");
const { injector } = await jiti.import("../../plugins/core/inject.ts");
const { FORYOU_INPUT } = await jiti.import("../../plugins/foryou/message-kind.ts"); // 4u registers its message kind (brook 12-10 repo split)
const { bindStatusHost, statusRowText } = await jiti.import("../../plugins/footer/status-text.ts");
const { host: footerHost } = await jiti.import("../../plugins/footer/host.ts");
const { host: chatHost } = await jiti.import("../../plugins/chat/host.ts");
// The Phi app answers the plugins' host queries; the footer's status wording reads the same talk state as the chat plugin.
const events = { on() {}, emit: (n, d) => { if (n === "phi:host:footer") Object.assign(d, footerHost()); if (n === "phi:host:chat") Object.assign(d, chatHost()); } };
bindStatusHost({ events });
const { default: registerChat } = await jiti.import("../../plugins/chat/index.ts", {});

function harness() {
	const sent = [], tools = {}, handlers = {}, renderers = new Set();
	const pi = { events, on: (e, f) => { (handlers[e] ??= []).push(f); }, registerTool: x => { tools[x.name] = x; }, registerCommand() {},
		registerMessageRenderer: k => renderers.add(k), sendMessage: (m, o) => sent.push({ m, o }), getSessionName: () => "talkq" };
	registerChat(pi);
	const status = new Map(), ctx = { cwd: "/w/talkq", hasUI: true, sessionManager: { getSessionId: () => "talkq-sid" }, ui: { setStatus: (k, v) => v === undefined ? status.delete(k) : status.set(k, v) } };
	for (const f of handlers.session_start ?? []) f({}, ctx);
	return { pi, sent, tools, renderers, run: p => tools.talk_queue.execute("1", p, undefined, undefined, ctx) };
}
const text = r => r.content.map(c => c.text).join("\n");

test("talk mode queues a chat message, a subagent notice and a 4u batch; row shows 'queue N'; tool lists/reads; off delivers one batch", async () => {
	const h = harness();
	T.setTalk(true);
	assert.equal(statusRowText(new Map()), undefined, "N=0: no queue text");
	T.talkSend(h.pi.sendMessage.bind(h.pi), { customType: "phi-chat", content: "[chat from phi] the spinner is fixed", display: true }, { triggerTurn: true, deliverAs: "followUp" });
	T.talkSender(h.pi)({ customType: "subagent-notify", content: "Background task completed: **worker**", display: true }, { triggerTurn: true });
	injector(h.pi, FORYOU_INPUT)({ kind: "4u", summary: "new messages: Parker", text: "[4u: new messages, 2025-11-11 10:00] Parker: demo Thursday?" }, { triggerTurn: true });
	assert.equal(h.sent.length, 0, "nothing injected mid-talk");
	assert.equal(T.talkQueued(), 3);
	assert.equal(statusRowText(new Map()), "queue 3", "Mac/phone row above the input");
	assert.equal(statusRowText(new Map([["phi-background", "1 job running"]])), "1 background job running, queue 3");
	assert.equal(T.talkText(), "talk mode", "the footer stays 'talk mode' (11-09)");

	assert.ok(h.tools.talk_queue, "talk_queue tool registered");
	const list = text(await h.run({ action: "list" }));
	const ids = [...list.matchAll(/^(\S+)\s/gm)].map(m => m[1]);
	assert.equal(ids.length, 3, list);
	assert.match(list, /spinner is fixed/); assert.match(list, /worker/); assert.match(list, /Parker/);
	const one = text(await h.run({ action: "read", id: ids[2] }));
	assert.match(one, /\[4u: new messages, 2025-11-11 10:00\] Parker: demo Thursday\?/);
	assert.equal(T.talkQueued(), 3, "reading does not remove");
	assert.match(text(await h.run({ action: "read", id: "nope" })), /no queued item/i);

	const r = T.setTalk(false);
	assert.deepEqual(r, { on: false, delivered: 3 });
	assert.equal(h.sent.length, 1, "one batch");
	const b = h.sent[0];
	assert.equal(b.m.customType, "phi-talk-queue");
	assert.ok(h.renderers.has("phi-talk-queue"), "shown as an injection row");
	for (const s of ["spinner is fixed", "Background task completed", "Parker: demo Thursday"]) assert.match(b.m.content, new RegExp(s));
	assert.equal(b.m.details.inject.kind, "talk queue");
	assert.deepEqual(b.o, { triggerTurn: true, deliverAs: "followUp" });
	assert.equal(T.talkQueued(), 0); assert.equal(statusRowText(new Map()), undefined, "count cleared");
});

test("a 4u tap or review (not a new-message batch) still goes straight in during talk mode", () => {
	const sent = [], pi = { registerMessageRenderer() {}, sendMessage: (m, o) => sent.push(m) };
	T.setTalk(true);
	injector(pi, FORYOU_INPUT)({ kind: "4u", summary: "tap", text: "[4u: brook tapped Parker]" });
	assert.equal(sent.length, 1); assert.equal(T.talkQueued(), 0);
	T.setTalk(false);
});

test("nothing queued: off sends nothing", () => {
	const sent = []; T.setTalk(true); T.loadTalk("talkq-empty", (m) => sent.push(m)); T.setTalk(true);
	assert.deepEqual(T.setTalk(false), { on: false, delivered: 0 }); assert.equal(sent.length, 0);
});
