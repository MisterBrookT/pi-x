// @area ui-phone @speed pr
// @passes-on-base test repair (12-09): the code changed on purpose or the test's setup was stale (CHANGELOG 2026-12-09)
// brook 2026-12-04: "a subagent notice shows as a small disclosure line '▸ subagent: Workflow child completed: t…', not the
// shared tool/message block. Two 'workflow re-attached' notices render as blocks holding only that title." Direction: "the
// phone must not depend on each plugin remembering to register. The phone shows a custom message the same way the Mac does,
// for every type, by default ... A new message type from any plugin must look right on the phone with zero phone-side code."
// Rule: every custom message is one block drawn by Pi's CustomMessageComponent (the type's renderer, else Pi's default
// "[type]" box); the collapsed text is the preview, Ctrl+O's text the full view. No '▸' line.
import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright";
import { initTheme } from "@earendil-works/pi-coding-agent";
import { createJiti } from "jiti";
import { SUBAGENT_MESSAGE_TYPES } from "../../../node_modules/pi-subagents/src/tui/subagent-messages.js";
import { remoteMessages } from "../../../plugins/remote/session/remote-state.ts";
import { startRemoteHub } from "../../../plugins/remote/hub/remote-hub.ts";
import { injectionMessage, injector } from "../../../plugins/core/inject.ts";

initTheme();
const jiti = createJiti(import.meta.url);
const child = { role: "custom", customType: "subagent-incremental-child-notify", display: true, timestamp: 1,
	content: "Workflow child completed: **task-2**\nWorkflow run: 4589f5f3\nChild run: ab97befa\nStatus: workflow still running",
	details: { childKey: "task-2", outcome: "completed", inject: { kind: "subagent", summary: "Workflow child completed: task-2" } } };
const reattached = { role: "custom", customType: "subagent-notify", display: true, timestamp: 2,
	content: "Background task stopped: **workflow**\n\nWorkflow stopped because the extension session was replaced or reloaded.\nWorkflow run: acb40c72-84d0\nAuto-resumed as 8b992986.",
	details: { runs: [{ agent: "workflow", status: "stopped", workflowRunId: "acb40c72-84d0", resumeNotice: "Auto-resumed as 8b992986." }] } };
const fresh = { role: "custom", customType: "brand-new-type", display: true, timestamp: 3, content: "the deploy finished\nall 3 checks green" };

// The plugins register their renderers with Pi as usual (a stub Pi here); nothing phone-side.
// Run from a subagent shell, PI_SUBAGENT_CHILD=1 makes pi-subagents register nothing (12-09); this test is the main Pi.
delete process.env.PI_SUBAGENT_CHILD;
const { default: registerPhiSubagents } = await jiti.import("../../../plugins/subagents/index.ts");
const { hostEvents } = await import("../../helpers/host-events.mjs");
const events = hostEvents();
const pi = new Proxy({}, { get: (_t, k) => k === "events" ? events : () => () => {} });
try { registerPhiSubagents(pi); } catch { /* renderers register first; the rest needs a real Pi */ }
injector(pi, "phi-todo-state");

test("every pi-subagents message type is one block with a non-empty preview, never a '▸' line", () => {
	for (const customType of SUBAGENT_MESSAGE_TYPES) {
		const [m] = remoteMessages([{ role: "custom", customType, display: true, timestamp: 1, content: `${customType} body text` }]);
		assert.ok(m.block, `${customType} is a block`);
		assert.ok(m.block.preview.trim(), `${customType} has a preview`);
		assert.doesNotMatch(m.html ?? "", /<details|▸/, customType);
	}
});

test("a workflow child notice names the child and its status", () => {
	const [m] = remoteMessages([child]);
	assert.match(m.block.preview, /task-2/);
	assert.match(m.block.preview, /completed/);
});

test("a workflow re-attached notice says which run, and Ctrl+O shows the notice itself", () => {
	const [m] = remoteMessages([reattached]);
	assert.match(m.block.preview, /workflow acb40c72 re-attached/);
	assert.match(m.block.full, /Auto-resumed as 8b992986/);
});

test("a custom type registered with no renderer anywhere gets Pi's default block: [type], then its content", () => {
	const [m] = remoteMessages([fresh]);
	assert.equal(m.html, undefined);
	assert.match(m.block.preview, /^\[brand-new-type\]\n\nthe deploy finished\nall 3 checks green$/);
});

for (const [name, viewport] of [["iPhone", { width: 402, height: 874 }], ["iPad", { width: 1180, height: 820 }], ["monitor", { width: 1920, height: 1080 }]]) {
	test(`page on ${name}: subagent, workflow, injection and unknown messages are message blocks with content`, async (t) => {
		const tk = "b".repeat(32), hub = await startRemoteHub({ token: tk, port: 0 }), browser = await chromium.launch();
		t.after(async () => { await browser.close(); await hub.close(); });
		const base = `http://127.0.0.1:${hub.port}`;
		const raw = [{ role: "user", content: "go", timestamp: 0 }, child, reattached, fresh,
			{ role: "custom", timestamp: 4, ...injectionMessage("phi-todo-state", { kind: "todo reminder", summary: "plan unchanged 3 turns", text: "[CURRENT TODO STATE]\nPlan unchanged" }) }];
		const messages = [...remoteMessages(raw), { id: "z", role: "assistant", text: "ok" }];
		await fetch(`${base}/agent/s1`, { method: "PUT", headers: { authorization: `Bearer ${tk}` }, body: JSON.stringify({ name: "x", named: true, cwd: "/tmp", busy: false, messages }) });
		const page = await browser.newPage({ viewport, hasTouch: name !== "monitor" });
		await page.addInitScript(() => { localStorage.phiRemoteSession = "s1"; localStorage.phiExpandAll = "0"; });
		await page.goto(`${base}/#token=${tk}`);
		const blocks = page.locator("details.msgblock");
		await page.waitForFunction(() => document.querySelectorAll("details.msgblock").length === 4);
		const texts = await blocks.allInnerTexts();
		assert.match(texts[0], /task-2/);
		assert.match(texts[1], /workflow acb40c72 re-attached/);
		assert.match(texts[2], /\[brand-new-type\][\s\S]*the deploy finished/);
		assert.match(texts[3], /^\[todo reminder\]\n\nplan unchanged 3 turns\n\n\[CURRENT TODO STATE\]/, "the summary once, then the text");
		for (const s of texts) assert.ok(s.split("\n").filter(l => l.trim()).length >= 2, `a block holds more than a title: ${s}`);
		assert.equal(await page.locator("details.inject, details.loop-ctx.quiet").count(), 0, "no '▸' line");
		const widths = await blocks.evaluateAll(els => els.map(e => Math.round(e.getBoundingClientRect().width)));
		assert.ok(widths.every(w => w === widths[0] && w <= viewport.width), `blocks share one width within the page (${widths})`);
		if (name === "iPhone") await page.screenshot({ path: ".shots/message-blocks-iphone.png", fullPage: false });
	});
}
