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

test("brook 11-09: 4u's system prompt is byte-identical when loops, lines, sessions, the board, the screen card and auto-closed change", async () => {
	const dir = tmp("fy-stable-"); process.env.PIX_PROACTIVE_DIR = dir; process.env.PIX_CHAT_DIR = tmp("fy-stable-chat-");
	mkdirSync(join(dir, "memory"), { recursive: true }); writeFileSync(join(dir, "memory", "SKILL.md"), "# brook\n- likes short answers\n");
	let live = [];
	const pi = fakePi(); register(pi, { dir, sessions: async () => live, cardPollMs: 60_000 });
	const before = await prompt(pi, "pix-foryou");
	assert.equal(before, `BASE\n\n${coordinatorContext(dir)}`);
	assert.match(before, /likes short answers/, "memory index stays");
	assert.doesNotMatch(before, /### Autonomy rules/, "brook 11-10: autonomy rules removed");
	assert.match(before, /loops tool action "list"/); assert.match(before, /chat tool action "board"/);
	writeFileSync(join(dir, "inbox.jsonl"), loop("a", { due: "2026-11-10", note: "- 2026-11-09: NEWEST", choices: [{ label: "Fix it", run: "s1" }] }));
	writeFileSync(join(dir, "lines.json"), JSON.stringify([{ id: "kestrel", name: "Kestrel", state: "running", updated: "", owner: { id: "S1", name: "mango", status: "eval done", at: "" } }]));
	appendFileSync(join(dir, "autoclosed.jsonl"), JSON.stringify({ id: "s9", name: "documents", cwd: "/d", summary: "Saved the PDF.", at: new Date().toISOString() }) + "\n");
	mkdirSync(join(process.env.PIX_CHAT_DIR, "nd")); writeFileSync(join(process.env.PIX_CHAT_DIR, "nd", "me.json"), JSON.stringify({ name: "nd", cwd: "/x", pid: process.pid, session: "s1", doing: "BOARD-DOING", at: 1 }));
	live = [{ id: "s1", name: "nd", cwd: "/x", busy: true }];
	const after = await prompt(pi, "pix-foryou");
	assert.equal(after, before);
	assert.doesNotMatch(after, /Loop a|NEWEST|kestrel|documents|BOARD-DOING|Fix it/);
});

test("brook 11-09: loops action=list returns open loops (title, due, autonomy, prepared, latest note), lines and the screen card; id gives one loop's full history", async () => {
	const dir = tmp("fy-list-"); process.env.PIX_PROACTIVE_DIR = dir;
	writeFileSync(join(dir, "inbox.jsonl"), loop("a", { due: "2026-11-10", autonomy: "prepare", prepared: "DRAFT-X", note: "- 2026-11-01: OLD\n- 2026-11-09: NEWEST", line: "kestrel" }) + loop("c", { status: "done" }));
	writeFileSync(join(dir, "lines.json"), JSON.stringify([{ id: "kestrel", name: "Kestrel", state: "running", updated: "" }]));
	const pi = fakePi(); register(pi, { dir, sessions: async () => [], cardPollMs: 60_000 });
	const list = (await pi.tools.get("loops").execute("x", { action: "list" })).content[0].text;
	assert.match(list, /### Open loops\n- id=a <prepare> \[needs brook, due 2026-11-10\] Loop a[\s\S]*prepared: DRAFT-X[\s\S]*latest: 2026-11-09: NEWEST/);
	assert.doesNotMatch(list, /OLD|id=c/);
	assert.match(list, /### Lines of work[\s\S]*line=kestrel "Kestrel"[\s\S]*open loops: a/);
	assert.match(list, /### The card on brook's screen now\nid=a "Loop a"/);
	const one = (await pi.tools.get("loops").execute("x", { action: "list", id: "a" })).content[0].text;
	assert.match(one, /2026-11-01: OLD[\s\S]*2026-11-09: NEWEST/);
});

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

test("brook 11-09: a line owner's system prompt is byte-identical when its line, jobs and shared memory change; job action=list reads them", async () => {
	const dir = tmp("fy-line-"); process.env.PIX_PROACTIVE_DIR = dir;
	mkdirSync(join(dir, "memory"), { recursive: true }); writeFileSync(join(dir, "memory", "SKILL.md"), "# brook\n- MEM-ONE\n");
	writeFileSync(join(dir, "lines.json"), JSON.stringify([{ id: "kestrel", name: "Kestrel", state: "STATE-ONE", updated: "", owner: { id: "S-K", name: "mango", status: "", at: "" } }]));
	const pi = fakePi(); register(pi, { dir, sessions: async () => [], cardPollMs: 60_000, summarize: async () => {} });
	const before = await prompt(pi, "S-K");
	assert.match(before, /Shared memory \(line "Kestrel", id kestrel\)/);
	assert.match(before, /job tool action "list"/);
	writeFileSync(join(dir, "memory", "SKILL.md"), "# brook\n- MEM-TWO\n");
	writeFileSync(join(dir, "lines.json"), JSON.stringify([{ id: "kestrel", name: "Kestrel", state: "STATE-TWO", updated: "", owner: { id: "S-K", name: "mango", status: "eval done", at: "" } }]));
	writeFileSync(join(dir, "inbox.jsonl"), loop("k1", { line: "kestrel", status: "onit", session: "S-K", note: "- 2026-11-09: JOB-NOTE" }));
	assert.equal(await prompt(pi, "S-K"), before);
	assert.doesNotMatch(before, /MEM-|STATE-/);
	const ctx = { sessionManager: { getSessionId: () => "S-K" } };
	const r = (await pi.tools.get("job").execute("x", { action: "list" }, undefined, undefined, ctx)).content[0].text;
	assert.match(r, /STATE-TWO[\s\S]*id=k1 \[onit\] Loop k1; latest: 2026-11-09: JOB-NOTE[\s\S]*MEM-TWO/);
});
