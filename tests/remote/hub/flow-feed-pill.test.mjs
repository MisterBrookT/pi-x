// @passes-on-base the pin is a no-op on main; it keeps this test on a closed inspector once wide screens open it by default (brook 12-08)
// @area ui-phone @speed pr
// brook 12-02: "Remove the 'Feed' button at the top-right of the phone chat page" (the "< Feed" pill floating over the
// 4u chat; it may come back inside the inspector later). The 4u chat shows no Feed/Chat pill at any width, the first
// message is clear, and the input box stays. Since the toggle is gone, 4u always opens in the chat, even if an old
// device remembered the feed view.
import test from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { startRemoteHub } from "../../../plugins/remote/hub/remote-hub.ts";

for (const [layout, viewport] of [["iPhone", { width: 402, height: 874 }], ["iPad", { width: 1180, height: 820 }], ["monitor", { width: 1920, height: 1080 }]]) {
	test(`4u chat (${layout} ${viewport.width}): no Feed pill, opens in the chat, input box shown`, async t => {
		const token = "f".repeat(32), hub = await startRemoteHub({ token, port: 0 }), browser = await chromium.launch();
		t.after(async () => { await browser.close(); await hub.close(); });
		const base = `http://127.0.0.1:${hub.port}`;
		await fetch(`${base}/agent/phi-foryou`, { method: "PUT", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify({ name: "4u", cwd: "/tmp", busy: false, messages: [{ id: "u1", role: "user", text: "status?" }, { id: "a1", role: "assistant", text: "pill fixture" }] }) });
		const page = await (await browser.newContext({ viewport, hasTouch: layout !== "monitor" })).newPage();
		const errors = []; page.on("pageerror", e => errors.push(e.message));
		await page.addInitScript(() => { localStorage.phiRemoteSession = "phi-foryou"; localStorage.phiFyView = "feed"; localStorage.phiWs = JSON.stringify({ insp: false }); });
		await page.goto(`${base}/#token=${token}`); await page.getByText("pill fixture").waitFor();
		await page.waitForTimeout(400);
		assert.equal(await page.locator("#fyDog, .fy-back").count(), 0, "no Feed pill");
		const pills = await page.evaluate(() => [...document.querySelectorAll("button")].filter(b => b.offsetParent && /^\W*(Feed|Chat)\W*$/.test(b.textContent.trim())).length);
		assert.equal(pills, 0, "no Feed/Chat toggle button");
		assert.ok(await page.evaluate(() => document.body.classList.contains("fy-chatmode")), "opens in the chat");
		assert.ok(await page.locator("#input").isVisible(), "input box visible");
		assert.deepEqual(errors, []);
	});
}
