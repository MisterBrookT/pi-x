// @area ui-mac @speed commit
// brook 2026-12-22 (task standalone-ui): "decouple UI plugins from Phi for Pi standalone. Use Pi native behavior and
// optional lazy host via shared/host-services.ts; no dropped features." update_plan works in plain Pi: the plan text,
// the widget, the restore from the session and the job-end reminder need no Phi app.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { SessionManager, createEventBus } from "@earendil-works/pi-coding-agent";
import register from "../../plugins/todo/index.ts";

const root = fileURLToPath(new URL("../..", import.meta.url));
const sdk = process.env.PI_TEST_SDK ?? "@earendil-works/pi-coding-agent";

test("Pi loads todo without the Phi app", async t => {
	const { DefaultResourceLoader, SettingsManager } = await import(sdk);
	const agentDir = await mkdtemp(join(tmpdir(), "pi-todo-"));
	t.after(() => rm(agentDir, { recursive: true, force: true }));
	const loader = new DefaultResourceLoader({ cwd: agentDir, agentDir, settingsManager: SettingsManager.inMemory(), noExtensions: true,
		additionalExtensionPaths: [join(root, "plugins/todo/index.ts")] });
	await loader.reload();
	assert.deepEqual(loader.getExtensions().errors, []);
	const [ext] = loader.getExtensions().extensions;
	assert.ok(ext.tools.has("update_plan"));
});

function plain() {
	const sm = SessionManager.inMemory(), handlers = new Map(), tools = new Map(), events = createEventBus(), widgets = {}, sent = [];
	register({ events, on: (n, h) => handlers.set(n, h), registerTool: v => tools.set(v.name, v), registerCommand() {}, registerMessageRenderer() {},
		getActiveTools: () => ["update_plan"], setActiveTools() {}, sendMessage: (m, o) => sent.push([m, o]) });
	const ctx = { sessionManager: sm, ui: { setWidget: (k, v) => { widgets[k] = v; }, notify() {}, theme: { fg: (_c, s) => s } } };
	return { sm, handlers, tool: tools.get("update_plan"), ctx, widgets, sent, events };
}
const theme = { fg: (_c, s) => s, bold: s => s };

test("no host: the plan is echoed, drawn as a widget, shown as a call line, and restored from the session", async () => {
	const h = plain();
	h.handlers.get("session_start")({}, h.ctx);
	const r = await h.tool.execute("t", { explanation: "split it", plan: [{ step: "a", status: "completed" }, { step: "b", status: "in_progress", after: [1] }, { step: "c", status: "pending", after: [2] }] }, undefined, undefined, h.ctx);
	assert.equal(r.content[0].text, "split it\n[✓] a\n[→] b\n[ ] c (after 2)");
	assert.ok(h.widgets["phi-todo"], "the widget is set through Pi's own setWidget");
	const lines = h.widgets["phi-todo"](undefined, theme).render(80).join("\n");
	assert.match(lines, /todo 1\/3 now: b/);
	assert.match(h.tool.renderCall({ explanation: "split it", plan: [] }, theme).render(80).join(""), /update_plan split it/);
	// restore: a new run of the plugin reads the plan back from the stored result
	h.sm.appendMessage({ role: "toolResult", toolCallId: "t", toolName: "update_plan", content: r.content, details: r.details, isError: false, timestamp: 0 });
	const again = plain();
	for (const e of h.sm.getEntries()) again.sm.appendMessage?.(e.message ?? {});
	again.handlers.get("session_start")({}, { ...again.ctx, sessionManager: h.sm });
	assert.ok(again.widgets["phi-todo"], "the plan comes back after a restart");
});

test("no host: a step waiting on a job gets a reminder as a plain Pi message when the job ends", async () => {
	const h = plain();
	h.handlers.get("session_start")({}, h.ctx);
	await h.tool.execute("t", { plan: [{ step: "wait for it", status: "in_progress", job: "j1" }] }, undefined, undefined, h.ctx);
	h.events.emit("phi:background-job-end", { id: "j1", state: "completed" });
	const [m, o] = h.sent.at(-1);
	assert.equal(m.customType, "phi-todo-state");
	assert.match(m.content, /Job j1 completed: update step 1 \(wait for it\)/);
	assert.equal(m.details.inject.kind, "todo reminder");
	assert.deepEqual(o, { deliverAs: "steer" });
});
