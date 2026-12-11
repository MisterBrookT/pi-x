// @area ui-phone @speed pr
// @passes-on-base repo split 3b (2026-12-10): personal-plugin cases moved to phi-personal; the base cases are unchanged
// brook 11-14: "the filter in iPhone or iPad is not consistent with what is shown in Mac. This is a long-term problem in
// our extension. Please fix it." One session state; the Mac and the phone (iPhone, iPad, monitor) must show the same
// item set: plan, 4u strip, status row, worker lines, footer, and how much of each tool's output a collapsed row shows.
// A filter added on one side only fails here. Also (brook 11-14 "check every 30 seconds ... seems a bit like hard
// code"): a screen part change pushes through an event, not a poll.
import test from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { startRemoteHub } from "../../../plugins/remote/hub/remote-hub.ts";
import { screenRows, todoPart, statusPart, setScreenPart, onScreenChange } from "../../../plugins/core/screen-state.ts";
import { renderTodoList } from "../../../plugins/todo/todo-list.ts";
import { shownRow, subagentLine } from "../../../plugins/core/subagent-line.ts";
import { initTheme } from "@earendil-works/pi-coding-agent";
import { recordToolRenderers } from "../../../plugins/core/shown-renderers.ts";
import { remoteMessages } from "../../../plugins/remote/session/remote-state.ts";
import { createAllToolRenderers } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/core/tools/renderers/index.js";

initTheme();
const NOW = Date.now();
const foryou = { count: 2, folded: false, rows: [
	{ id: "a", kind: "ask", text: "Reply to Sam about the lease", who: "Sam", urgent: true },
	{ id: "b", kind: "loop", text: "Check the relay deploy", who: "" },
] };
const todo = todoPart([{ id: 1, text: "v5 whole plan to brook", status: "done" }, { id: 2, text: "news-infra: first-seen", status: "active" }, { id: 3, text: "Ship it", status: "pending" }]);
const status = statusPart("2 background jobs, next check 18:04", false);
const subagents = [shownRow({ agent: "worker", task: "Kestrel repo", running: true, startedAt: NOW - 64_000, model: "opus 5.5" }, NOW)];
const screen = screenRows({ foryou, todo, status, subagents });
const footer = { right: "claude-opus-5-5 low", metrics: "CH 73.1% 58.2%/220k" };
const many = n => Array.from({ length: n }, (_, i) => `line ${i + 1}`).join("\n");
const TOOLS = [["bash", { command: "ls" }, many(30)], ["grep", { pattern: "x" }, many(30)], ["find", { pattern: "*" }, many(30)], ["ls", { path: "." }, many(30)], ["read", { path: "a.txt" }, many(30)], ["write", { path: "b.txt", content: "x" }, "Wrote b.txt"], ["web_search", { query: "q" }, many(30)]];

/** Lines of output the Mac's own Pi renderer shows for a collapsed, successful result (no hint lines). */
function macLines(name, args, out) {
	const r = createAllToolRenderers()[name];
	const theme = { fg: (_c, t) => t, bold: t => t, bg: (_c, t) => t };
	const keep = name in createAllToolRenderers() ? null : 10;  // Pi's fallback renderer shows 10 for any other tool
	if (keep !== null) return out.split("\n").slice(0, keep);
	const comp = r.renderResult({ content: [{ type: "text", text: out }], details: {} }, { expanded: false, isPartial: false }, theme, { args, state: {}, isError: false, showImages: false, cwd: "/tmp", lastComponent: undefined, expanded: false });
	const text = (comp?.render?.(200) ?? []).join("\n");
	return text.replace(/\x1b\[[0-9;]*m/g, "").split("\n").map(l => l.trim()).filter(l => /^line \d+$/.test(l) || l === "Wrote b.txt");
}


test("a screen part change tells its watcher at once (no poll); an unchanged part does not", () => {
	const seen = [];
	onScreenChange("test", k => seen.push(k));
	try {
		setScreenPart("todo", todo);
		setScreenPart("todo", structuredClone(todo));
		setScreenPart("todo", todoPart([{ id: 1, text: "new plan", status: "active" }]));
		setScreenPart("todo", undefined);
		assert.deepEqual(seen, ["todo", "todo", "todo"], "three real changes, one same value skipped");
	} finally { onScreenChange("test", undefined); }
});
