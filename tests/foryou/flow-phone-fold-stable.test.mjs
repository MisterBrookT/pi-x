// @area 4u @speed slow
// brook 2026-11-12: "Phone 4u card is unstable: he taps to open the popup, taps to close, then agent activity (tool runs,
// steps, new events) re-opens it by itself. Rule: the popup opens/closes ONLY on a user tap." Cause: every Mac snapshot
// carries the strip's folded flag as last drawn on the Mac; a snapshot sent before the Mac saw the tap overwrote it.
// Also brook 11-12: the strip shows at most stripMax rows (config, default 3) then "+N more", on the phone too.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addLive } from "../../plugins/foryou/live-strip.ts";
import { forYouStrip } from "../../plugins/foryou/for-you-list.ts";
import { forYouHub } from "../../plugins/foryou/hub.ts";
import { startRemoteHub } from "../../plugins/remote/hub/remote-hub.ts";

test("phone 4u strip: closed stays closed and open stays open across agent snapshots; rows capped at stripMax", async t => {
	const { chromium } = await import("playwright");
	const d = mkdtempSync(join(tmpdir(), "fy-stable-")); mkdirSync(join(d, "memory")); writeFileSync(join(d, "inbox.jsonl"), "");
	for (let i = 0; i < 8; i++) addLive(d, { source: `WeChat: P${i}`, sourceKey: `wechat:p${i}`, why: `P${i} asks thing ${i}` });
	const token = "s".repeat(32), hub = await startRemoteHub({ token, port: 0, home: d, plugins: [forYouHub({ dir: d })] });
	const browser = await chromium.launch();
	t.after(async () => { await browser.close(); await hub.close(); });
	const base = `http://127.0.0.1:${hub.port}`, h = { authorization: `Bearer ${token}` };
	let n = 0;
	const push = (folded) => fetch(`${base}/agent/pix-foryou`, { method: "PUT", headers: h, body: JSON.stringify({ name: "4u", named: true, cwd: d, busy: true, messages: [{ id: "m", role: "assistant", text: "Working", tools: [{ id: `t${++n}`, name: "bash", label: `step ${n}` }] }], screen: [{ kind: "foryou", foryou: { ...forYouStrip(d), folded } }] }) });
	await push(false);
	const page = await browser.newPage({ viewport: { width: 402, height: 874 }, hasTouch: true });
	const errors = []; page.on("pageerror", e => errors.push(e.message));
	await page.addInitScript(() => { localStorage.pixWs = JSON.stringify({ insp: true }); /* brook 11-26: these rows live in the inspector now */ localStorage.pixRemoteSession = "pix-foryou"; localStorage.pixFyView = "chat"; });
	await page.goto(`${base}/#token=${token}`);
	const strip = page.locator("#liveStrip"), rows = strip.locator(".lv"), head = strip.locator("[data-lv-fold]");
	await rows.first().waitFor();
	assert.equal(await rows.count(), 3, "stripMax default 3");
	assert.match(await strip.locator("[data-lv-more]").textContent(), /\+5 more/);
	await page.screenshot({ path: ".shots/fy-stable-open.png" });

	await head.click();
	await page.waitForFunction(() => !document.querySelector("#liveStrip .lv"));
	// Agent activity: snapshots that still carry the Mac's old (open) fold, plus a new item.
	for (let i = 0; i < 5; i++) { if (i === 2) addLive(d, { source: "WeChat: New", sourceKey: "wechat:new", why: "New asks" }); await push(false); await page.waitForTimeout(150); }
	assert.equal(await rows.count(), 0, "closed stays closed");
	assert.equal(await head.getAttribute("aria-expanded"), "false");

	await head.click();
	await rows.first().waitFor();
	for (let i = 0; i < 5; i++) { await push(true); await page.waitForTimeout(150); }
	assert.equal(await rows.count(), 3, "open stays open");
	assert.deepEqual(errors, []);
});
