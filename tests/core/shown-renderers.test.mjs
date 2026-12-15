// @area ui-phone @speed commit
// brook 2026-12-03: "tool calls on the phone/iPad page use ad-hoc renderings (e.g. a green block 'chat send 4u' plus raw
// result text). Make them follow Pi's official tool block, with no per-tool ad-hoc views ... Tools that define
// renderCall/renderResult: reuse their rendered text, don't hand-code per tool." And for subagent messages: "collapsed =
// the agent, its task summary and status/result headline; expanded = full task and full result. Same for completion notices."
import test from "node:test";
import assert from "node:assert/strict";
import { initTheme } from "@earendil-works/pi-coding-agent";
import { createAllToolRenderers } from "../../node_modules/@earendil-works/pi-coding-agent/dist/core/tools/renderers/index.js";
import { renderSubagentMessage } from "../../node_modules/pi-subagents/src/tui/subagent-messages.js";
import { recordToolRenderers, registerMessageRenderer, shownTool } from "../../plugins/core/shown-renderers.ts";
import { remoteMessages } from "../../plugins/remote/session/remote-state.ts";

initTheme();
const out = Array.from({ length: 30 }, (_, i) => `line ${i}`).join("\n");

test("a tool's block text is Pi's own renderCall/renderResult, collapsed and expanded", () => {
	recordToolRenderers("bash", () => createAllToolRenderers().bash);
	const s = shownTool("bash", "c1", { command: "ls -la" }, { content: [{ type: "text", text: out }] });
	assert.equal(s.call, "$ ls -la");
	assert.equal(s.preview, "... (25 earlier lines, ctrl+o to expand)\nline 25\nline 26\nline 27\nline 28\nline 29", "bash: Pi's 5-line tail");
	assert.equal(s.full, out, "expanded: every line, no cut");
	const [m] = remoteMessages([
		{ role: "assistant", timestamp: 1, content: [{ type: "toolCall", id: "c1", name: "bash", arguments: { command: "ls -la" } }] },
		{ role: "toolResult", toolCallId: "c1", content: [{ type: "text", text: out }] },
	]);
	assert.deepEqual([m.tools[0].call, m.tools[0].preview, m.tools[0].output], [s.call, s.preview, s.full]);
});

test("a tool with no renderer gets Pi's fallback: the first 10 lines, then '... (N more lines, ctrl+o to expand)'", () => {
	const [m] = remoteMessages([
		{ role: "assistant", timestamp: 1, content: [{ type: "toolCall", id: "z", name: "no_renderer_tool", arguments: { q: "x" } }] },
		{ role: "toolResult", toolCallId: "z", content: [{ type: "text", text: out }] },
	]);
	const t = m.tools[0];
	assert.equal(t.call, undefined);
	assert.equal(t.preview.split("\n").length, 11);
	assert.match(t.preview, /^line 0\n[\s\S]*line 9\n\.\.\. \(20 more lines, ctrl\+o to expand\)$/);
	assert.equal(t.output, out);
});

test("a subagent completion notice is one block: agent, status and task collapsed; the full result expanded", () => {
	registerMessageRenderer({ registerMessageRenderer() {} }, "subagent-notify", renderSubagentMessage);
	const result = Array.from({ length: 40 }, (_, i) => `finding ${i}`).join("\n");
	const [m] = remoteMessages([{ role: "custom", customType: "subagent-notify", display: true, timestamp: 1,
		content: `Background task completed: **worker** (fix the relay deploy)\n\n${result}`, details: { runs: [{ agent: "worker", status: "completed" }] } }]);
	assert.equal(m.background, undefined, "no ad-hoc background card");
	const [head] = m.block.preview.split("\n");
	assert.equal(head, "[subagent] worker completed");
	assert.match(m.block.preview, /fix the relay deploy/, "the task shows collapsed");
	assert.match(m.block.preview, /more lines, ctrl\+o to expand\)$/);
	assert.doesNotMatch(m.block.preview, /finding 39/);
	assert.match(m.block.full, /finding 0\n[\s\S]*finding 39$/, "expanded: the whole result");
	assert.doesNotMatch(m.block.preview + m.block.full, /·|click to expand/, "native Pi wording");
});

// brook 12-03 (Mac slow, typing stuck): every phone snapshot re-rendered every tool call of the session; 4u sat at
// 85-90% CPU in nativeLine. A finished message renders once: the same messages render no tool again.
test("a snapshot of the same messages renders each tool call once, not once per snapshot", () => {
	let calls = 0;
	const real = createAllToolRenderers().bash;
	recordToolRenderers("bash", () => ({ ...real, renderResult: (...a) => { calls++; return real.renderResult(...a); } }));
	const messages = [
		{ role: "assistant", timestamp: 1, content: [{ type: "toolCall", id: "c9", name: "bash", arguments: { command: "ls" } }] },
		{ role: "toolResult", toolCallId: "c9", content: [{ type: "text", text: out }] },
	];
	const first = remoteMessages(messages);
	const n = calls;
	assert.ok(n > 0, "rendered once");
	for (let i = 0; i < 5; i++) assert.deepEqual(remoteMessages(messages), first, "same output");
	assert.equal(calls, n, "five more snapshots render nothing again");
});
