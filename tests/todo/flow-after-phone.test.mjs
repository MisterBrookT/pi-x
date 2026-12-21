// @area job/subagents @speed pr
// brook 11-10 (via 4u), "yes, that's more simple": the phone todo bar shows unfinished prerequisites inline,
// "b (after 2)", like the Mac widget; a row without "(after …)" can start now. One case per layout.
import { openInspector } from "../helpers/inspector.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { screenRows, todoPart } from "../../plugins/core/screen-state.ts";
import { renderTodoList } from "../../plugins/todo/todo-list.ts";
import { startRemoteHub } from "../../plugins/remote/hub/remote-hub.ts";

const items = [{ id: "1", text: "a1", status: "done" }, { id: "2", text: "a2", status: "active" }, { id: "3", text: "b", status: "pending", dependsOn: ["1", "2"] }, { id: "4", text: "c", status: "pending" }];

for (const [layout, viewport] of [["iPhone", { width: 402, height: 874 }], ["iPad", { width: 1180, height: 820 }], ["monitor", { width: 1920, height: 1080 }]]) {
	test(`11-10 brook 'more simple' (${layout}): todo rows read like the Mac widget, (after …) inline`, { timeout: 120_000 }, async t => {
		const { chromium } = await import("playwright");
		const d = mkdtempSync(join(tmpdir(), "todo-after-")), token = "a".repeat(32);
		const hub = await startRemoteHub({ token, port: 0, home: d });
		const browser = await chromium.launch();
		t.after(async () => { await browser.close(); await hub.close(); });
		const base = `http://127.0.0.1:${hub.port}`;
		await fetch(`${base}/agent/s1`, { method: "PUT", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify({ name: "s1", named: true, cwd: d, busy: false, messages: [{ id: "m", role: "assistant", text: "Morning" }], screen: screenRows({ todo: todoPart(items) }) }) });
		const page = await browser.newPage({ viewport, hasTouch: layout !== "monitor" });
		await page.addInitScript(() => { localStorage.phiWs = JSON.stringify({ insp: true }); /* brook 11-26: todo lives in the inspector now */ localStorage.phiRemoteSession = "s1"; });
		await page.goto(`${base}/#token=${token}`); await openInspector(page);
		await page.getByText("Morning").waitFor();
		await page.locator("#todoBar summary").click();
		const rows = await page.locator("#todoList li").evaluateAll(els => els.map(e => [...e.children].map(c => c.textContent).join(" ")));
		const mac = renderTodoList(todoPart(items).items, 200).map(l => l.replace(/^(✓|>) /, ""));
		assert.deepEqual(rows, mac);
		assert.deepEqual(rows, ["1 a1", "2 a2", "3 b (after 2)", "4 c"]);
	});
}
