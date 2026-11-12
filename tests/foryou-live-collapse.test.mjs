// @area 4u @speed slow
// brook 11-04: the "N waiting" strip took most of the iPhone screen. Its header now folds the rows away.
// brook 11-09: the header is the Mac's "4u N" and the fold is the Mac's (ctrl+\\), so it is remembered on the Mac.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addLive, readLive } from "../plugins/foryou/live-strip.ts";
import { readFolded, forYouStrip } from "../plugins/foryou/for-you-list.ts";
import { forYouHub } from "../plugins/foryou/hub.ts";
import { startRemoteHub } from "../plugins/remote/hub/remote-hub.ts";

for (const [layout, viewport] of [["iPhone", { width: 402, height: 874 }], ["iPad", { width: 1180, height: 820 }], ["monitor", { width: 1920, height: 1080 }]]) {
	test(`live strip (${layout}): the 'N waiting' header folds the rows; remembered across reload; new arrivals stay folded; nothing dropped; keyboard works`, async t => {
		const { chromium } = await import("playwright");
		const d = mkdtempSync(join(tmpdir(), "fy-fold-")); mkdirSync(join(d, "memory")); writeFileSync(join(d, "inbox.jsonl"), "");
		for (let i = 0; i < 8; i++) addLive(d, { source: `WeChat: P${i}`, sourceKey: `wechat:p${i}`, why: `P${i} asks thing ${i}` });
		const token = "f".repeat(32), hub = await startRemoteHub({ token, port: 0, home: d, plugins: [forYouHub({ dir: d })] });
		const browser = await chromium.launch();
		t.after(async () => { await browser.close(); await hub.close(); });
		const base = `http://127.0.0.1:${hub.port}`, h = { authorization: `Bearer ${token}` };
		await fetch(`${base}/agent/pix-foryou`, { method: "PUT", headers: h, body: JSON.stringify({ name: "4u", named: true, cwd: d, busy: true, messages: [{ id: "m", role: "assistant", text: "Morning chat" }] }) });
		const page = await browser.newPage({ viewport, hasTouch: layout !== "monitor" });
		const errors = []; page.on("pageerror", e => errors.push(e.message));
		const posts = []; page.on("request", r => { if (r.method() === "POST" && r.url().includes("/api/foryou/")) posts.push(r.url()); });
		await page.addInitScript(() => { localStorage.pixRemoteSession = "pix-foryou"; localStorage.pixFyView = "chat"; });
		await page.goto(`${base}/#token=${token}`);
		const strip = page.locator("#liveStrip"), rows = strip.locator(".lv"), head = strip.locator("[data-lv-fold]");
		await rows.nth(2).waitFor(); /* brook 11-12: stripMax default 3, then "+N more" */
		assert.equal(await head.getAttribute("aria-expanded"), "true");
		await page.screenshot({ path: `.shots/live-fold-open-${layout}.png` });
		const open = (await strip.boundingBox()).height;

		await head.click();
		await page.waitForFunction(() => !document.querySelector("#liveStrip .lv"));
		assert.equal(await head.getAttribute("aria-expanded"), "false");
		assert.match((await head.textContent()).trim(), /^4u 8/);
		const shut = (await strip.boundingBox()).height;
		assert.ok(shut < 50 && shut < open / 2, `one compact row (${shut}px vs ${open}px)`);
		assert.equal(readLive(d).length, 8, "folding drops nothing");
		assert.deepEqual(posts.map(u => u.split("/api/foryou/")[1]), ["fold"], "folding only sets the shared fold");
		assert.equal(readFolded(d), true, "the Mac strip folds too");
		await page.screenshot({ path: `.shots/live-fold-shut-${layout}.png` });

		// Remembered across a reload; a new arrival bumps the count but does not unfold.
		await page.reload();
		await head.waitFor();
		assert.equal(await head.getAttribute("aria-expanded"), "false");
		addLive(d, { source: "WeChat: New", sourceKey: "wechat:new", why: "New asks now" });
		// The Mac's 4u session re-sends its snapshot with the core-built foryou screen part when the strip changes.
		await fetch(`${base}/agent/pix-foryou`, { method: "PUT", headers: h, body: JSON.stringify({ name: "4u", named: true, cwd: d, busy: true, messages: [{ id: "m", role: "assistant", text: "Morning chat" }], screen: [{ kind: "foryou", foryou: forYouStrip(d) }] }) });
		await page.waitForFunction(() => /^4u 9/.test(document.querySelector("[data-lv-fold]")?.textContent.trim() || ""), null, { timeout: 12000 });
		assert.equal(await rows.count(), 0, "a new arrival does not unfold the strip");

		// Keyboard: the header is a real button; Enter unfolds and shows every row again.
		await head.focus();
		await page.keyboard.press("Enter");
		for (let i = 0; i < 100 && readFolded(d) !== false; i++) await new Promise(r => setTimeout(r, 50)); /* the /fold POST lands after the redraw */
		assert.equal(readFolded(d), false, "unfolded on the Mac too");
		// Like the real Mac: the fold changed the strip, so its snapshot is re-sent (the last one still said folded).
		await fetch(`${base}/agent/pix-foryou`, { method: "PUT", headers: h, body: JSON.stringify({ name: "4u", named: true, cwd: d, busy: true, messages: [{ id: "m", role: "assistant", text: "Morning chat" }], screen: [{ kind: "foryou", foryou: forYouStrip(d) }] }) });
		await page.waitForFunction(() => document.querySelectorAll("#liveStrip .lv").length === 3);
		assert.equal(await head.getAttribute("aria-expanded"), "true");
		assert.deepEqual(errors, []);
	});
}
