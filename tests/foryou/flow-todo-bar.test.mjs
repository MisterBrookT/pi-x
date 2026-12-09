// @area 4u @speed pr
// @passes-on-base setup only: an unused empty inbox.jsonl is no longer written (old-file migration deleted)
// brook 2026-11-25: "todo is absolutely good" ... "remember todo in 4u!!" PR #14 removed todo with goal and pins; todo
// comes back everywhere it was, 4u included. Rule: the 4u session with a plan shows its todo bar on the phone (iPad 1180),
// in the chat view, above the 4u strip and the input, with the Mac's count and current step.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addItem } from "../../plugins/foryou/items.ts";
import { forYouStrip } from "../../plugins/foryou/for-you-list.ts";
import { forYouHub } from "../../plugins/foryou/hub.ts";
import { screenRows, todoPart } from "../../plugins/core/screen-state.ts";
import { startRemoteHub } from "../../plugins/remote/hub/remote-hub.ts";

test("4u session shows its todo bar when it has a plan (iPad 1180)", { timeout: 60_000 }, async t => {
	const { chromium } = await import("playwright");
	const d = mkdtempSync(join(tmpdir(), "fy-todo-")); mkdirSync(join(d, "memory")); 	addItem({ text: "Finish the reimbursement Monday", source: "Feishu: Chen Kai" }, d);
	const todo = todoPart([{ id: "1", text: "Read the inbox", status: "done" }, { id: "2", text: "Draft the replies", status: "active" }, { id: "3", text: "Ship", status: "pending" }]);
	const token = "p".repeat(32), hub = await startRemoteHub({ token, port: 0, home: d, plugins: [forYouHub({ dir: d, start: async () => {} })] });
	const browser = await chromium.launch();
	t.after(async () => { await browser.close(); await hub.close(); });
	const base = `http://127.0.0.1:${hub.port}`;
	await fetch(`${base}/agent/phi-foryou`, { method: "PUT", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify({ name: "4u", named: true, cwd: d, busy: false, messages: [{ id: "m", role: "assistant", text: "Morning" }], screen: screenRows({ todo, foryou: forYouStrip(d) }) }) });
	const page = await browser.newPage({ viewport: { width: 1180, height: 820 }, hasTouch: true });
	const errors = []; page.on("pageerror", e => errors.push(e.message));
	await page.addInitScript(() => { localStorage.phiWs = JSON.stringify({ insp: true }); /* brook 11-26: these rows live in the inspector now */ localStorage.phiRemoteSession = "phi-foryou"; localStorage.phiFyView = "chat"; });
	await page.goto(`${base}/#token=${token}`);
	await page.locator("#todoBar").waitFor({ state: "visible", timeout: 12000 });
	assert.equal(await page.locator("#todoCount").textContent(), "1/3");
	assert.equal(await page.locator("#todoNow").textContent(), "Draft the replies");
	const y = id => page.evaluate(i => document.getElementById(i).getBoundingClientRect().top, id);
	assert.ok(await y("todoBar") < await y("input"), "todo bar above the input");
	await page.screenshot({ path: ".shots/foryou-todo-ipad.png" });
	assert.deepEqual(errors, []);
});
