// @area 4u @speed commit
// The 4u coordinator gets one tool and a map of open loops, only in its own session.
import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import register from "../../plugins/foryou/index.ts";
import { parseInbox } from "../../plugins/foryou/proactive.ts";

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
process.env.PHI_CHAT_DIR ??= mkdtempSync(join(tmpdir(), "phi-chat-empty-"));
// Two sessions in one folder share a name; 4u must see which is which (board name + session id).
for (const [n, sid] of [["mango", "A1"], ["mango-3", "C3"]]) { mkdirSync(join(process.env.PHI_CHAT_DIR, n), { recursive: true }); writeFileSync(join(process.env.PHI_CHAT_DIR, n, "me.json"), JSON.stringify({ name: n, cwd: "/w/mango", pid: process.pid, session: sid, doing: n === "mango-3" ? "Kestrel eval" : "", at: 1 })); }
const ctx = id => ({ sessionManager: { getSessionId: () => id } });




// brook 2026-12-21 (dev-loop): every release's upgrade check timed out on "the job tool call": foryou removed `job` from
// the active tools before each turn (a leftover from line sessions), so no session could start a job. Rule: foryou adds
// its own tool and leaves the job tool alone.
test("foryou keeps the job tool active", async () => {
	const pi = fakePi();
	pi.registerTool({ name: "job" });
	register(pi);
	for (const h of pi.handlers.before_agent_start ?? []) await h({}, ctx("S1"));
	assert.ok(pi.active.includes("foryou"), "foryou is added");
	assert.ok(pi.active.includes("job"), "job stays");
});
