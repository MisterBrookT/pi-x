// @area 4u @speed commit
// @passes-on-base setup only: an unused empty inbox.jsonl is no longer written (old-file migration deleted)
// brook 11-10 (prompt audit item 8): the Gmail MCP tools stay deferred (found with tool_search), never switched on up front
// by the foryou plugin. (12-14: the 4u session and its prompt are gone; any session runs this plugin.)
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import register from "../../plugins/foryou/index.ts";


test("the foryou plugin never switches the Gmail MCP tools on; they stay deferred for tool_search", async () => {
	const d = mkdtempSync(join(tmpdir(), "fy-audit-")); 	const handlers = {}, sets = [];
	const pi = { registerTool() {}, registerShortcut() {}, registerCommand() {}, registerMessageRenderer() {}, registerMarkdownTransformer() {}, sendMessage() {}, sendUserMessage() {},
		getAllTools: () => ["read", "tool_search", "gmail_send_email", "gmail_search_emails"].map(name => ({ name })),
		getActiveTools: () => ["read", "tool_search"], setActiveTools: t => sets.push(t), on: (e, h) => { (handlers[e] ??= []).push(h); } };
	register(pi, { dir: d, cardPollMs: 60_000 });
	const ctx = { mode: "print", hasUI: false, cwd: d, sessionManager: { getSessionId: () => "s1" }, ui: {} };
	for (const h of handlers.before_agent_start ?? []) await h({ systemPrompt: "" }, ctx);
	assert.ok(sets.length, "the plugin sets its tools");
	for (const s of sets) {
		assert.ok(!s.some(n => /^gmail/i.test(n)), `no gmail tool up front: ${s}`);
		assert.ok(s.includes("tool_search"), "tool_search stays on, so deferred tools are found");
	}
});
