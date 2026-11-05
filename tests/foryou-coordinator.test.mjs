// The For you coordinator gets one tool and a map of open loops, only in its own session.
import assert from "node:assert/strict";
import test from "node:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import register from "../plugins/foryou/index.ts";
import { parseInbox } from "../plugins/foryou/proactive.ts";

function fakePi() {
	const handlers = {}, tools = new Map(); let active = ["read", "bash"];
	return {
		handlers, tools, get active() { return active; },
		registerShortcut() {}, registerMarkdownTransformer() {}, registerMessageRenderer() {}, sendMessage() {},
		registerTool: t => { tools.set(t.name, t); active = [...active, t.name]; },
		getActiveTools: () => active, setActiveTools: a => { active = a; }, getAllTools: () => [...tools.values()],
		on: (e, h) => { (handlers[e] ??= []).push(h); },
	};
}
process.env.PIX_CHAT_DIR ??= mkdtempSync(join(tmpdir(), "pix-chat-empty-"));
// Two sessions in one folder share a name; For you must see which is which (board name + session id).
for (const [n, sid] of [["mango", "A1"], ["mango-3", "C3"]]) { mkdirSync(join(process.env.PIX_CHAT_DIR, n), { recursive: true }); writeFileSync(join(process.env.PIX_CHAT_DIR, n, "me.json"), JSON.stringify({ name: n, cwd: "/w/mango", pid: process.pid, session: sid, doing: n === "mango-3" ? "Kestrel eval" : "", at: 1 })); }
const ctx = id => ({ sessionManager: { getSessionId: () => id } });

test("coordinator: loops tool and context only in the For you session", async () => {
	const dir = mkdtempSync(join(tmpdir(), "pix-coord-"));
	writeFileSync(join(dir, "inbox.jsonl"), JSON.stringify({ id: "a", at: "2026-10-09T00:00:00Z", title: "Test Databento", why: "w", action: "x", refs: [], source: "王梓萱", sourceKey: "f:a", howToRead: "", status: "pending", project: "~/nd" }) + "\n");
	writeFileSync(join(dir, "memory.md"), "- nd = ~/nd\n");
	const handed = [];
	const pi = fakePi();
	register(pi, { dir, sessions: async () => [{ id: "s1", name: "nd", cwd: "/x" }], handOff: async (...a) => (handed.push(a), true) });

	const [start] = pi.handlers.session_start, [before] = pi.handlers.before_agent_start;
	start({}, ctx("other"));
	assert.ok(!pi.active.includes("loops"), "other sessions do not see the tool");
	assert.equal(await before({ systemPrompt: "BASE" }, ctx("other")), undefined, "nor the context");

	start({}, ctx("pix-foryou"));
	assert.ok(pi.active.includes("loops"));
	const { systemPrompt } = await before({ systemPrompt: "BASE" }, ctx("pix-foryou"));
	assert.match(systemPrompt, /^BASE\n\n## Who you are: For you[\s\S]*## Proactive coordinator/);
	assert.match(systemPrompt, /id=a \[needs brook\] Test Databento[\s\S]*project: ~\/nd/);
	assert.match(systemPrompt, /nd = ~\/nd/);
	assert.match(systemPrompt, /- nd \(s1\) in \/x/);
	assert.doesNotMatch(systemPrompt, /Small loops|Real work in a project/, "no hard routing rules: it decides");

	const run = p => pi.tools.get("loops").execute("c1", p).then(r => r.content[0].text);
	assert.match(systemPrompt, /- mango-3 \(C3\) in \/w\/mango: Kestrel eval/, "For you sees each session's id next to its board name");
	assert.match(await run({ action: "handoff", id: "a", into: "C3" }), /Handed a to mango-3 \(C3\)\. Its reply comes back here/, "and is told exactly who got it");
	handed.length = 0;
	assert.match(await run({ action: "handoff", id: "a", into: "new", cwd: "~/nd" }), /Handed a to a new session/);
	assert.deepEqual(handed, [["a", "new", "~/nd"]]);
	assert.match(await run({ action: "handoff", id: "a" }), /to do it here, just do it/);
	assert.equal(await run({ action: "note", id: "a", text: "signed up" }), "Noted.");
	assert.equal(await run({ action: "later", id: "a" }), "Parked.");
	assert.equal(await run({ action: "drop", id: "a" }), "Dropped.");
	assert.match(await run({ action: "create", title: "Reply to Oak", why: "He asks for the curve", source: "群", refs: ["m1"], line: "bench" }), /^Card \w+ is on brook's For you \(discuss: default\)\.$/);
	assert.equal(await run({ action: "create", title: "x" }), "create needs title, why and source.");
	assert.equal(await run({ action: "note", text: "x" }), "This action needs id.");
	assert.match(await run({ action: "remember", card: "index", add: ["Prefers Cmd shortcuts, never Option"] }), /^Proposed \(id \w+\); not saved/);
	assert.doesNotMatch((() => { try { return readFileSync(join(dir, "memory", "index.md"), "utf8"); } catch { return ""; } })(), /Prefers Cmd shortcuts/, "remember only proposes");
	assert.match(await run({ action: "rule", scope: "line", match: "bench", autonomy: "prepare" }), /^Proposed .*Rules now:\n/s);
	assert.match(await run({ action: "line", name: "Trading Arena", state: "Landing page draft", step: "Wire waitlist" }), /^Line trading-arena updated\.$/);
	assert.match(await run({ action: "line", id: "trading-arena", state: "Live" }), /updated/);
	const { systemPrompt: sp2 } = await before({ systemPrompt: "B" }, ctx("pix-foryou"));
	assert.match(sp2, /## Who you are: For you[\s\S]*not a coding session[\s\S]*"remember"/);
	assert.match(sp2, /line=trading-arena "Trading Arena"[^\n]*Live/);
	assert.match(await run({ action: "drop", id: "a" }), /No open loop/);
	const [it] = parseInbox(readFileSync(join(dir, "inbox.jsonl"), "utf8"));
	assert.equal(it.status, "dismissed"); assert.match(it.note, /signed up/);
});

test("regression: coordinator context says a question is not a request to change loops", async () => {
	const { coordinatorContext } = await import("../plugins/foryou/proactive-store.ts");
	const { mkdtempSync, writeFileSync } = await import("node:fs");
	const { tmpdir } = await import("node:os");
	const dir = mkdtempSync(tmpdir() + "/fy-");
	writeFileSync(dir + "/inbox.jsonl", "");
	assert.match(coordinatorContext(dir, [], new Date()), /a question is not a request to act/);
});

test("coordinator tool: next moves a loop on, done closes it as handled", async () => {
	const dir = mkdtempSync(join(tmpdir(), "pix-coord-"));
	writeFileSync(join(dir, "inbox.jsonl"), ["a", "b"].map(id => JSON.stringify({ id, at: "2026-10-09T00:00:00Z", title: id, why: "w", action: "x", refs: [], source: "s", sourceKey: "f:a", howToRead: "", status: "onit" })).join("\n") + "\n");
	const pi = fakePi();
	register(pi, { dir, sessions: async () => [] });
	const tool = pi.tools.get("loops");
	const out = await tool.execute("1", { action: "next", id: "a", button: "Send results to Parker", step: "Send Parker the results", text: "test done" });
	assert.match(out.content[0].text, /Moved a on/);
	await tool.execute("2", { action: "done", id: "b" });
	const items = parseInbox(readFileSync(join(dir, "inbox.jsonl"), "utf8"));
	assert.deepEqual(items.map(i => [i.id, i.status, i.button]), [["a", "pending", "Send results to Parker"], ["b", "done", undefined]]);
});
