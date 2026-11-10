// @area 4u @speed fast
// brook 11-09: dynamic state in the system prompt breaks the prompt cache (4u: 7 full rewrites in 60 calls).
// "only A, more simple": the system prompt holds only stable text; everything that changes is read with a tool on demand
// (loops action=list for loops, lines and the card on screen; chat action=board for open and auto-closed sessions;
// job action=list for a line owner's line, jobs and shared memory).
import assert from "node:assert/strict";
import test from "node:test";
import { mkdirSync, mkdtempSync, writeFileSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import register from "../plugins/foryou/index.ts";
import registerChat from "../plugins/chat/index.ts";
import * as chat from "../plugins/chat/chat.ts";
import { coordinatorContext } from "../plugins/foryou/proactive-store.ts";

const tmp = p => mkdtempSync(join(tmpdir(), p));
const loop = (id, extra = {}) => JSON.stringify({ id, at: new Date().toISOString(), title: `Loop ${id}`, why: "w", action: "x", refs: [], source: "Feishu", sourceKey: "f", howToRead: "", status: "pending", ...extra }) + "\n";

function fakePi() {
	const handlers = {}, tools = new Map(); let active = ["read"];
	return {
		handlers, tools, get active() { return active; },
		registerShortcut() {}, registerCommand() {}, registerMarkdownTransformer() {}, registerMessageRenderer() {}, sendMessage() {}, appendEntry() {},
		events: { on() { return () => {}; }, emit() {} },
		registerTool: t => { tools.set(t.name, t); active = [...active, t.name]; },
		getActiveTools: () => active, setActiveTools: a => { active = a; }, getAllTools: () => [...tools.values()],
		on: (e, h) => { (handlers[e] ??= []).push(h); },
	};
}
const prompt = async (pi, id) => { let p; for (const f of pi.handlers.before_agent_start) { const r = await f({ systemPrompt: "BASE" }, { sessionManager: { getSessionId: () => id }, mode: "print", ui: {} }); if (r?.systemPrompt) p = r.systemPrompt; } return p; };



test("brook 11-09: chat action=board returns the open sessions (with session id); brook 11-10: live ones only, no auto-closed list", async t => {
	const dir = tmp("fy-board-"); process.env.PIX_PROACTIVE_DIR = dir;
	const root = tmp("fy-board-chat-"); process.env.PIX_CHAT_DIR = root;
	appendFileSync(join(dir, "autoclosed.jsonl"), JSON.stringify({ id: "s9", name: "documents", cwd: "/d", summary: "Saved the PDF.", at: new Date().toISOString() }) + "\n");
	const peer = chat.join_({ name: "nd", cwd: "/x", pid: process.pid, session: "s1", at: 0, status: "busy", doing: "rescore" }, () => {}, root);
	t.after(() => peer.close());
	const handlers = {}, tools = {};
	registerChat({ events: { on() {}, emit() {} }, on: (e, f) => { (handlers[e] ??= []).push(f); }, registerTool: x => { tools[x.name] = x; }, registerMessageRenderer() {}, sendMessage() {}, getSessionName: () => "for-you" });
	const ctx = { cwd: "/for-you", hasUI: false, ui: { setStatus() {} } };
	for (const f of handlers.session_start) f({}, ctx);
	t.after(() => { for (const f of handlers.session_shutdown) f({}, ctx); });
	const r = (await tools.chat.execute("1", { action: "board" }, undefined, undefined, ctx)).content[0].text;
	assert.match(r, /nd \(s1\) \[busy\] \/x\n\s+doing: rescore/);
	assert.doesNotMatch(r, /Auto-closed|documents/, "brook 11-10: the board lists live sessions only");
});

