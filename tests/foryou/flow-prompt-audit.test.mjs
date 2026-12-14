// @area 4u @speed commit
// @passes-on-base setup only: an unused empty inbox.jsonl is no longer written (old-file migration deleted)
// brook 11-10 (prompt audit items 7-8): 4u's prompt does not carry the about-me SKILL.md (it is a skill and loads when
// needed): 4u gets 4u-prompt.md only (12-14: 4u.md is gone) (brook 11-18: people live in the about-me skill). The Gmail MCP tools stay deferred in 4u
// (found with tool_search), never switched on up front by the foryou plugin.
import assert from "node:assert/strict";
import test from "node:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { coordinatorContext } from "../../plugins/foryou/proactive-store.ts";
import register from "../../plugins/foryou/index.ts";

test("4u's prompt is 4u-prompt.md only: not SKILL.md, a leftover 4u.md (brook 12-14) or people", () => {
	const d = mkdtempSync(join(tmpdir(), "fy-audit-")), m = join(d, "memory"); mkdirSync(m);
		writeFileSync(join(m, "SKILL.md"), "# brook\n- SKILL-ONLY-FACT-4410\n");
	writeFileSync(join(m, "4u.md"), "# How 4u works\n- FORYOU-RULE-2207\n");
	writeFileSync(join(m, "people.md"), "# People\n\n## Parker (PM)\n- Parker-LINE-9031\n- second line not shown\n");
	const p = coordinatorContext();
	assert.doesNotMatch(p, /SKILL-ONLY-FACT/);
	assert.doesNotMatch(p, /FORYOU-RULE-2207/);
	assert.doesNotMatch(p, /Parker-LINE-9031/);
});

test("the 4u session never switches the Gmail MCP tools on; they stay deferred for tool_search", async () => {
	const d = mkdtempSync(join(tmpdir(), "fy-audit-")); 	const handlers = {}, sets = [];
	const pi = { registerTool() {}, registerShortcut() {}, registerCommand() {}, registerMessageRenderer() {}, registerMarkdownTransformer() {}, sendMessage() {}, sendUserMessage() {},
		getAllTools: () => ["read", "tool_search", "gmail_send_email", "gmail_search_emails"].map(name => ({ name })),
		getActiveTools: () => ["read", "tool_search"], setActiveTools: t => sets.push(t), on: (e, h) => { (handlers[e] ??= []).push(h); } };
	register(pi, { dir: d, sessions: async () => [], cardPollMs: 60_000, badge: () => {} });
	const ctx = { mode: "print", hasUI: false, cwd: d, sessionManager: { getSessionId: () => "phi-foryou" }, ui: {} };
	for (const h of handlers.before_agent_start ?? []) await h({ systemPrompt: "" }, ctx);
	assert.ok(sets.length, "4u sets its tools");
	for (const s of sets) {
		assert.ok(!s.some(n => /^gmail/i.test(n)), `no gmail tool up front: ${s}`);
		assert.ok(s.includes("tool_search"), "tool_search stays on, so deferred tools are found");
	}
});
