// @area ui-mac @speed pr
// @passes-on-base repo split 3b (2026-12-10): personal-plugin cases moved to phi-personal; the base cases are unchanged
// brook's settled decisions. Each rule is the comment and the name of its test (date and brook's words); a later change that brings one back fails here.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { renderTodoList } from "../../plugins/todo/todo-list.ts";
// brook 2026-11-22 (/strip): these rules describe the full strip; lean (the default) folds it to one line each.
{ const { createJiti: cj } = await import("jiti"); (await cj(import.meta.url).import("../../plugins/shared/strip-registry.ts")).applyStripPreset("full", false); }

const src = path => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");

// Pi's widget map: insertion order, every set re-inserts the key at the end.

// Rule (brook 11-05): 'the todo widget is always above the 4u strip', whatever order the widgets were added

// Rule (brook 11-06/11-08): 'no Later button anywhere' and 'two states, Do or Close' - no 'later' state or button in 4u

// Rule (brook 11-08): the todo list is '1 text', only '> ' active and '✓ ' done marks, no '#', rails or circles
test("11-08 brook: the todo list is '1 text', only '> ' active and '✓ ' done marks, no '#', rails or circles", () => {
	const t = (id, text, status = "pending", extra = {}) => ({ id, text, status, ...extra });
	const lines = renderTodoList([t("1", "Inspect", "done"), t("2", "Build", "active"), t("3", "Ship", "pending", { dependsOn: ["1"] })], 80);
	assert.deepEqual(lines, ["✓ 1 Inspect", "> 2 Build", "3 Ship"]);
	for (const l of lines) assert.doesNotMatch(l, /#|›|○|●|◌|◐|│|├|└|─/);
});


// Rule (brook 11-09): 'drop the Async agents header row; each running subagent is one line: name, what it's doing, time used, model', no [fresh], tool uses, window, spent, long-running, last activity, no '·'
test("11-09 brook: 'drop the Async agents header row; each running subagent is one line: name, what it's doing, time used, model', no [fresh], tool uses, window, spent, long-running, last activity, no '·'", async () => {
	const { createJiti } = await import("jiti");
	// pi-subagents 0.87 (phi arch step 3b, brook 11-10 "MOVE ... the one-line widget ... into plugins/subagents"): Phi draws the lines.
	const { renderWidget, shortModelName } = await import("../../plugins/subagents/subagent-widget.ts");
	const theme = { fg: (_c, s) => s, bold: s => s };
	const now = Date.now();
	const job = (n, task, model) => ({ asyncId: `j${n}`, asyncDir: `/tmp/j${n}`, status: "running", mode: "single", agents: ["worker"], context: "fresh", stepsTotal: 1,
		activityState: "active_long_running", lastActivityAt: now - 5000, toolCount: 12, turnCount: 4, totalTokens: { input: 9000, output: 800, total: 9800 },
		startedAt: now - (7 * 60 + 56) * 1000, updatedAt: now, steps: [{ agent: "worker", status: "running", task, model }] });
	assert.equal(shortModelName("anthropic/claude-opus-5-5"), "opus 5.5");
	for (const jobs of [[job(1, "Fix arena question filter", "anthropic/claude-opus-5-5")], [job(1, "Fix arena question filter", "anthropic/claude-opus-5-5"), job(2, "Check the deploy gate on 3320 today please now", "openai-codex/gpt-6.1-sol")]]) {
		let factory;
		renderWidget({ hasUI: true, ui: { setWidget: (_k, v) => { factory = v; }, getToolsExpanded: () => false } }, jobs);
		const lines = factory(undefined, theme).render(100).map(l => l.trim());
		assert.equal(lines.length, jobs.length, JSON.stringify(lines));
		assert.match(lines[0], /^\S worker {2}Fix arena question filter {2}7m5\ds {2}opus 5\.5$/);
		if (lines[1]) assert.match(lines[1], /worker {2}Check the deploy gate on 3320  7m5\ds  gpt-6.1-sol$/);
		assert.doesNotMatch(lines.join("\n"), /Async agents|agent running|\[fresh\]|tool|window|spent|long-running|last activity|·/);
	}
});

// Rule (brook 11-09): 'model should show opus 5.5. and prompt redacted? what is this', every subagent line has the task in the parent's words and the model with its version; a workflow shows one line per child
test("11-09 brook: 'model should show opus 5.5. and prompt redacted? what is this', every subagent line has the task in the parent's words and the model with its version; a workflow shows one line per child", async () => {
	const { createJiti } = await import("jiti");
	const { renderWidget, shortModelName } = await import("../../plugins/subagents/subagent-widget.ts");
	assert.deepEqual(["phi-anthropic/claude-opus-5-5:low", "anthropic/claude-sonnet-5", "openai-codex/gpt-6.1-sol:high"].map(shortModelName), ["opus 5.5", "sonnet 5", "gpt-6.1-sol"]);
	const theme = { fg: (_c, s) => s, bold: s => s }, now = Date.now(), t0 = now - (7 * 60 + 49) * 1000;
	const single = { asyncId: "s", asyncDir: "/tmp/s", status: "running", mode: "single", agents: ["worker"], startedAt: now - 702_000, updatedAt: now,
		steps: [{ agent: "worker", status: "running", description: "[prompt redacted]", sessionName: "worker: ~/workspace/tools/mlkit: split mlkit/jobs/core.py (1,954 ...", model: "phi-anthropic/claude-opus-5-5:low" }] };
	const child = (id, words) => ({ asyncId: id, asyncDir: `/tmp/${id}`, status: "running", mode: "single", agents: ["worker"], startedAt: t0, updatedAt: now,
		steps: [{ agent: "worker", status: "running", description: "[prompt redacted]", sessionName: `worker: ${words} ...`, model: "phi-anthropic/claude-sonnet-5" }] });
	const flow = { asyncId: "w", asyncDir: "/tmp/w", status: "running", mode: "workflow", agents: ["worker", "worker"], startedAt: t0, updatedAt: now,
		steps: [{ agent: "worker", label: "task-1", status: "running", runId: "c1", sessionName: "worker: ~/workspace/tools/mlkit: split core.py into jobs modules ...", startedAt: t0 },
			{ agent: "worker", label: "task-2", status: "running", runId: "c2", sessionName: "worker: fix the arena question filter today ...", startedAt: t0 }] };
	let factory;
	renderWidget({ hasUI: true, ui: { setWidget: (_k, v) => { factory = v; }, getToolsExpanded: () => false } }, [single, flow, child("c1", "~/workspace/tools/mlkit: split core.py"), child("c2", "fix the arena")]);
	const lines = factory(undefined, theme).render(120).map(l => l.trim());
	assert.deepEqual(lines.map(l => l.replace(/^\S /, "")), [
		"worker  split mlkit/jobs/core.py (1,954  11m42s  opus 5.5",
		"worker  split core.py into jobs modules  7m49s  sonnet 5",
		"worker  fix the arena question filter today  7m49s  sonnet 5",
	]);
	assert.doesNotMatch(lines.join("\n"), /prompt redacted|task-\d|×/);
});

// Rule (brook 11-09): a reload that stops only the workflow wrapper is not a red ✗: one quiet line 're-attached: 1 running, 1 done'; red only when a child actually failed
test("11-09 brook: a reload that stops only the workflow wrapper is not a red ✗: one quiet line 're-attached: 1 running, 1 done'; red only when a child actually failed", async () => {
	const { createJiti } = await import("jiti");
	const { buildCompletionDetails } = await createJiti(import.meta.url).import("../../node_modules/pi-subagents/src/runs/background/notify.js");
	const { reattachedLine } = await import("../../plugins/subagents/subagent-widget.ts");
	const reload = (kids) => buildCompletionDetails({ id: "w1", runId: "w1", agent: "workflow", mode: "workflow", success: false, state: "stopped", stopped: true,
		summary: "Workflow stopped because the extension session was replaced or reloaded. Async children that were still running keep running; relaunch the same workflow script to reuse finished children.",
		results: kids.map(([key, status]) => ({ workflowKey: key, runId: `r-${key}`, agent: "worker", status, output: "" })) });
	assert.equal(reattachedLine(reload([["task-1", "running"], ["task-2", "completed"]])), "re-attached: 1 running, 1 done");
	assert.equal(reattachedLine(reload([["task-1", "failed"], ["task-2", "completed"]])), undefined, "a failed child keeps the red ✗");
	const userStop = buildCompletionDetails({ id: "w2", runId: "w2", agent: "workflow", mode: "workflow", success: false, state: "stopped", stopped: true, summary: "Workflow stopped.", results: [] });
	assert.equal(reattachedLine(userStop), undefined, "a real stop is still shown as stopped");
	// pi-subagents 0.87 groups notices (details.runs) and auto-resumes the stopped wrapper: that is the reload too.
	const grouped = (notice, status = "stopped") => ({ runs: [{ agent: "workflow", status, runId: "w3", workflowRunId: "w3", resumeNotice: notice }] });
	assert.equal(reattachedLine(grouped("Auto-resumed as w4.")), "re-attached");
	assert.equal(reattachedLine(grouped("Not auto-resumed: script changed")), undefined, "not resumed: stays loud");
	assert.equal(reattachedLine(grouped("Auto-resumed as w4.", "failed")), undefined);
});

// Rule (brook 11-09): 'do we in talk mode? I cannot see it in status line, which i asked yesterday': talk shows in the footer (brook 11-09: not above the input) and survives a restart
test("11-09 brook: 'do we in talk mode? I cannot see it in status line, which i asked yesterday': talk shows in the footer (brook 11-09: not above the input) and survives a restart", async () => {
	const { mkdtempSync } = await import("node:fs"), { tmpdir } = await import("node:os"), { join } = await import("node:path");
	process.env.PHI_HOME = mkdtempSync(join(tmpdir(), "talk-"));
	const T = await import("../../plugins/shared/talk.ts"), { statusPart } = await import("../../plugins/core/screen-state.ts");
	const sent = [];
	T.loadTalk("s1", m => sent.push(m)); T.setTalk(true); T.talkSend(m => sent.push(m), { customType: "x", content: "a" });
	assert.equal(T.talkText(), "talk mode" /* brook 11-09: no queued count */);
	assert.notEqual(statusPart("Waiting on phi, talk mode, 1 queued", true)?.kind, "talk", "never in the row above the input");
	(globalThis).__phiTalk = undefined; // a restart: new process, globalThis empty
	T.loadTalk("s1", m => sent.push(m));
	assert.equal(T.talkText(), "talk mode" /* brook 11-09: no queued count */, "restored from ~/.phi/talk/s1.json");
	assert.equal(T.setTalk(false).delivered, 1); assert.equal(sent.length, 1);
	T.loadTalk("s2"); assert.equal(T.talkOn(), false, "per session");
	delete process.env.PHI_HOME;
});