// @area ui-phone @speed pr
// @passes-on-base test audit 2026-12-14: removes duplicate cases or shares one browser; same behaviour
// brook 11-09 (via 4u): "resume after an app switch must keep the last page (no blank page with 'Reconnecting...')".
// iPadOS may freeze the page (stream drops) or discard it (full reload while the Mac is slow to answer).
// Either way the last page stays on screen: the chat, the 4u rows, the subagent lines.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startRemoteHub } from "../../../plugins/remote/hub/remote-hub.ts";

// The three-layout resume case is phi's tests/remote/hub/flow-resume-keeps-page.test.mjs (test audit 2026-12-14: an exact copy lived here).

// brook 11-09 iPad screenshot: after an app switch the page went blank under "Reconnecting...", the app squeezed to the top,
// the sidebar cut off at "Settings", and 4u showed the page's own older "1 waiting" strip instead of the Mac's.
test("11-09 brook 'sometimes the looking becomes this, very weird': resume at 1180 keeps messages and sidebar, then shows the Mac's state", async t => {
	const { chromium } = await import("playwright");
	const d = mkdtempSync(join(tmpdir(), "resume2-")), token = "q".repeat(32);
	const hub = await startRemoteHub({ token, port: 0, home: d });
	const browser = await chromium.launch();
	t.after(async () => { await browser.close(); await hub.close().catch(() => {}); });
	const base = `http://127.0.0.1:${hub.port}`, h = { authorization: `Bearer ${token}` };
	const fy = n => ({ kind: "foryou", foryou: { count: n, folded: false, rows: Array.from({ length: n }, (_, i) => ({ id: `c${i}`, kind: "card", text: `Card ${i}`, who: "" })) } });
	const put = (n, model) => fetch(`${base}/agent/phi-foryou`, { method: "PUT", headers: h, body: JSON.stringify({ name: "4u", named: true, cwd: d, busy: false, messages: [{ id: "m", role: "assistant", text: "Morning brook" }], screen: [fy(n)], footer: { right: model } }) });
	await put(2, "Auto: Claude Opus 5.5, low");
	const ctx = await browser.newContext({ viewport: { width: 1180, height: 820 }, hasTouch: true }), page = await ctx.newPage();
	await page.addInitScript(() => { localStorage.phiWs = JSON.stringify({ insp: true }); /* brook 11-26: these rows live in the inspector now */ localStorage.phiRemoteSession = "phi-foryou"; localStorage.phiFyView = "chat"; });
	await page.goto(`${base}/#token=${token}`);
	await page.getByText("Morning brook").waitFor();
	await page.getByText("Card 1").waitFor();
	// Typing when the app switch happens: the keyboard offset from then must not survive the return.
	await page.evaluate(() => document.documentElement.style.setProperty("--keyboard-offset", "700px"));
	const vis = v => page.evaluate(v => { Object.defineProperty(document, "hidden", { value: !v, configurable: true }); Object.defineProperty(document, "visibilityState", { value: v ? "visible" : "hidden", configurable: true }); document.dispatchEvent(new Event("visibilitychange")); }, v);
	await vis(false);
	await ctx.setOffline(true); // the stream drops while away
	await put(3, "Auto: Claude Opus 5.5, low"); // the Mac moves on meanwhile
	await vis(true);
	await page.waitForTimeout(300);
	const offline = await page.evaluate(() => ({ app: document.querySelector(".app").getBoundingClientRect().height, msg: !!document.querySelector("#messages")?.textContent.includes("Morning brook"), side: document.querySelector("#sidebar,.sidebar,aside")?.getBoundingClientRect().height ?? 0 }));
	assert.ok(offline.app > 800, `the app fills the screen, got ${offline.app}`);
	assert.ok(offline.msg, "messages stay while reconnecting");
	assert.ok(offline.side > 800 || offline.side === 0, "sidebar not cut off");
	await ctx.setOffline(false);
	await vis(false); await vis(true); // the next return reconnects underneath
	await page.getByText("Card 2").waitFor({ timeout: 8000 });
	assert.equal(await page.locator("#liveStrip .fy-row").count(), 3, "same 4u rows as the Mac");
	assert.ok(await page.getByText("Morning brook").isVisible());
	assert.match(await page.locator("body").innerText(), /Claude Opus 5\.5/);
	await page.screenshot({ path: ".shots/resume-1180-after.png" });
});
