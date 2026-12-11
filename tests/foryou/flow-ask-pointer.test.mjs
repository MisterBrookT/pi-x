// @area 4u @speed pr
// brook 2026-12-11: moved from the phi base (tests/core/question-events.test.mjs): the 4u pointer renders only with the 4u
// plugin, which lives here; the base keeps the askPointers rule.
// brook 11-17: "one owner per fact, every screen shows it." The question belongs only to the asking session; the Mac
// picker, the phone/iPad card and 4u show that same one, and answering anywhere closes it everywhere. 4u shows a
// pointer, not a copy: one line "<session> asks: <question>"; tapping opens that session at the question; it goes
// away by itself once answered or cancelled, because it reads the hub's session state.
import test from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { startRemoteHub } from "../../plugins/remote/hub/remote-hub.ts";

for (const [layout, viewport] of [["iPhone", { width: 402, height: 874 }], ["iPad", { width: 1180, height: 820 }]]) {
	test(`4u pointer (${layout}): shown while open, tap opens the session at its card, gone once answered`, async t => {
		const token = "p".repeat(32);
		const hub = await startRemoteHub({ token, port: 0 });
		const base = `http://127.0.0.1:${hub.port}`, h = { authorization: `Bearer ${token}` };
		const browser = await chromium.launch();
		t.after(async () => { await browser.close(); await hub.close(); });
		const question = { id: "q1", question: "Ship it now?", options: [{ label: "Ship" }, { label: "Wait" }] };
		const put = (sid, b) => fetch(`${base}/agent/${sid}`, { method: "PUT", headers: h, body: JSON.stringify({ name: sid === "phi-foryou" ? "4u" : "phi", named: true, cwd: "/tmp", busy: false, messages: [{ id: "u", role: "user", text: "go" }], ...b }) });
		await put("phi-foryou", {});
		await put("s1", { question });
		const list = await (await fetch(`${base}/api/sessions`, { headers: h })).json();
		assert.equal(list.find(s => s.id === "s1").asks, "Ship it now?", "the sidebar list marks the asking session with its question");
		const page = await browser.newPage({ viewport, hasTouch: true });
		await page.addInitScript(() => { localStorage.phiWs = JSON.stringify({ insp: true }); /* brook 11-26: the 4u strip (with ask pointers) lives in the inspector */ localStorage.phiRemoteSession = "phi-foryou"; localStorage.phiFyView = "chat"; });
		await page.goto(`${base}/#token=${token}`);
		const ptr = page.locator('[data-ask-ptr="s1"]');
		await ptr.waitFor({ timeout: 8000 });
		assert.equal((await ptr.textContent()).trim(), "phi asks: Ship it now?");
		assert.equal(await page.locator('[data-ask="q1"]').count(), 0, "4u shows no copy of the card");
		await page.screenshot({ path: `.shots/question-pointer-${layout}.png` });
		await ptr.click();
		await page.locator('[data-ask="q1"]').waitFor({ timeout: 8000 });
		// Answered (Mac, phone, anywhere): the session's state loses the question; back in 4u the pointer is gone.
		await put("s1", {});
		await page.locator('[data-ask="q1"]').waitFor({ state: "detached", timeout: 8000 });
		await page.evaluate(() => open("phi-foryou"));
		await page.waitForFunction(() => current?.id === "phi-foryou", null, { timeout: 8000 });
		await page.waitForTimeout(300);
		assert.equal(await ptr.count(), 0, "pointer gone once answered");
	});
}
