// @area job/subagents @speed commit
// tools 2026-12-26: a child on Auto must name the model really in use, and its result says once when it moved and why.
import test from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const dir = process.env.PHI_SUBAGENT_RUNS_DIR = mkdtempSync(join(tmpdir(), "model-note-"));
const { inUse, phoneRows } = await import("../../plugins/subagents/subagent-widget.ts");
const { withModelNote } = await import("../../plugins/subagents/model-note.ts");
const AUTO = "phi-auto/auto:high", OPUS = "phi-anthropic/claude-opus-5-6";
const row = step => phoneRows([{ asyncId: "a", status: "running", mode: "single", startedAt: 1, steps: [{ agent: "scout", label: "look", status: "running", ...step }] }], 60_000)[0];

function run(id, step, notes = []) {
	mkdirSync(join(dir, id), { recursive: true });
	const sessionFile = join(dir, id, "session.jsonl");
	writeFileSync(sessionFile, notes.map(text => JSON.stringify({ type: "custom", customType: "phi-model-note", data: { text } })).join("\n") + "\n");
	writeFileSync(join(dir, id, "status.json"), JSON.stringify({ runId: id, steps: [{ agent: "scout", sessionFile, ...step }] }));
}
const notify = (runs, content = "Background task completed: **scout**\n\nscout:\nthe answer") => ({ customType: "subagent-notify", content, details: { runs } });

test("the line names the model behind Auto; a child given a model reads as before", () => {
	assert.equal(row({ requestedModel: AUTO, model: OPUS }).model, "auto: opus 5.6");
	assert.equal(row({ requestedModel: AUTO, model: "phi-auto/auto" }).model, "auto", "no answer yet");
	assert.equal(row({ requestedModel: `${OPUS}:low`, model: OPUS }).model, "opus 5.6");
});

test("the result names the model and says once when it moved and why", () => {
	run("r1", { requestedModel: AUTO, model: OPUS }, ["moved from gpt-6.2-sol to claude-opus-5-6: login refused (dmind)"]);
	const sent = notify([{ runId: "r1", agent: "scout" }]), { content, details } = withModelNote(sent);
	assert.equal(details.modelNote, "Model: auto: opus 5.6; moved from gpt-6.2-sol to claude-opus-5-6: login refused (dmind)");
	assert.equal(content, sent.content, "pi-subagents knows the report by its text");
});

test("a workflow says it for each child; a child given a model is named only when its login was refused", () => {
	run("c1", { requestedModel: AUTO, model: OPUS }); run("c2", { requestedModel: `${OPUS}:low`, model: OPUS });
	run("c3", { requestedModel: "phi-codex/gpt-6.2-sol:high", model: "phi-codex/gpt-6.2-sol" }, ["gpt-6.2-sol: login refused (dmind)"]);
	const kids = ["c1", "c2", "c3"].map((runId, i) => ({ runId, agent: "scout", workflowKey: `task-${i + 1}` }));
	const { details } = withModelNote(notify([{ runId: "w", agent: "workflow", childRuns: kids }], "Background task completed: **workflow**\nrest"));
	assert.equal(details.modelNote, "Model of task-1: auto: opus 5.6\nModel of task-3: gpt-6.2-sol: login refused (dmind)");
});

test("another message, a run without files and a plain child stay as they are", () => {
	run("p", { requestedModel: `${OPUS}:low`, model: OPUS });
	for (const m of [notify([{ runId: "p" }]), notify([{ runId: "gone" }]), { customType: "other", content: "x", details: {} }, notify(undefined)]) assert.equal(withModelNote(m), m);
});

test("right after a move the line names the new model, before its first answer, and follows later moves", () => {
	const sessionFile = join(dir, "live.jsonl"), step = { status: "running", requestedModel: AUTO, model: "phi-codex/gpt-6.2-sol", sessionFile };
	const now = () => inUse([step])[0].model, add = to => JSON.stringify({ type: "custom", customType: "phi-model-note", data: { to, text: "x" } }) + "\n";
	assert.equal(now(), "phi-codex/gpt-6.2-sol", "no file yet");
	writeFileSync(sessionFile, `{"type":"message","text":"é"}\n${add(OPUS)}`); assert.equal(now(), OPUS);
	const next = add("phi-codex/gpt-6.2-sol"); appendFileSync(sessionFile, next.slice(0, 30)); assert.equal(now(), OPUS, "half a line waits");
	appendFileSync(sessionFile, next.slice(30)); assert.equal(now(), "phi-codex/gpt-6.2-sol");
	assert.equal(inUse([{ ...step, requestedModel: OPUS, model: OPUS }])[0].model, OPUS, "a child given a model has no moves");
});
