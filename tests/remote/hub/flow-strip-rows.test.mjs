// @area ui-phone @speed pr
// brook 11-09 (iPad, 4u strip in a chat session): "only x is okay". Tapping a row already puts it in the box, so a row is its
// text plus x: no Do, no Decide. Every kind (loop, image share, weekly review) looks the same: same height, same x column.
// brook 11-11: the 4u memory row is gone (Memory asks now: Save / Don't save), so the strip has asks and cards only.
// A refused tap ("This card was already answered") never leaves a line under the strip.
import test from "node:test";
import { openInspector } from "../../helpers/inspector.mjs";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { startRemoteHub } from "../../../plugins/remote/hub/remote-hub.ts";

const rows = [
	{ id: "a1", kind: "ask", verb: "do", who: "Oak Yang", text: "Oak Yang shares an image for Kestrel" },
	{ id: "a2", kind: "ask", verb: "reply", who: "Chen Kai", text: "Chen Kai: timesheet, overdue" },
	{ id: "c1", kind: "card", text: "Weekly review" },
	{ id: "c2", kind: "card", text: "WISE talk, overdue" },
];
for (const [layout, viewport] of [["iPhone", { width: 390, height: 844 }], ["iPad", { width: 1180, height: 820 }], ["monitor", { width: 1920, height: 1080 }]]) {
	test(`4u strip (${layout}): one row format for every kind, x only, no Do/Decide, no leftover line`, async t => {
		const token = "s".repeat(32), hub = await startRemoteHub({ token, port: 0 }), browser = await chromium.launch();
		t.after(async () => { await browser.close(); await hub.close(); });
		const base = `http://127.0.0.1:${hub.port}`;
		await fetch(`${base}/agent/phi-foryou`, { method: "PUT", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify({ name: "4u", cwd: "/tmp", busy: false, messages: [{ id: "1-1", role: "assistant", text: "hello strip" }], screen: [{ kind: "foryou", foryou: { count: rows.length, folded: false, rows } }] }) });
		const page = await (await browser.newContext({ viewport, hasTouch: viewport.width < 1900 })).newPage();
		await page.addInitScript(() => { localStorage.phiWs = JSON.stringify({ insp: true }); /* brook 11-26: these rows live in the inspector now */ localStorage.phiRemoteSession = "phi-foryou"; localStorage.phiFyChat = "1"; });
		await page.goto(`${base}/#token=${token}`); await page.getByText("hello strip").waitFor(); await openInspector(page);
		await page.evaluate(r => { forYou.live = r.filter(x => x.kind === "ask").map(x => ({ id: x.id, who: x.who, verb: x.verb })); renderLive(); }, rows);
		const got = await page.evaluate(() => [...document.querySelectorAll("#liveStrip .fy-row")].map(e => { const b = [...e.querySelectorAll("button")], x = b.at(-1)?.getBoundingClientRect(); return { cls: e.className.replace(/\b(lv-on|lv-cur)\b/g, "").trim(), h: Math.round(e.getBoundingClientRect().height), buttons: b.map(y => y.textContent.trim() || y.getAttribute("aria-label")), xr: x && Math.round(x.right), bold: e.querySelectorAll("b").length }; }));
		assert.equal(got.length, rows.length, "a row per item");
		for (const g of got) assert.deepEqual(g.buttons, ["Close"], `x only: ${JSON.stringify(g)}`);
		assert.ok(got.every(g => !/^(Do|Decide)$/.test(g.buttons[0])), "no Do or Decide");
		assert.equal(new Set(got.map(g => g.cls)).size, 1, "one row format: " + got.map(g => g.cls).join(" | "));
		assert.equal(new Set(got.map(g => g.h)).size, 1, "same height: " + got.map(g => g.h));
		assert.equal(new Set(got.map(g => g.xr)).size, 1, "same x column: " + got.map(g => g.xr));
		assert.ok(got.every(g => !g.bold), "no bold name");
		// brook 11-09: "items just be same. I enter, it comes into the input box, that is enough, so we can discuss and decide one by one."
		// Tap (iPhone, iPad) or Enter on a focused row (iPad hardware keyboard, monitor) puts the text in the input; nothing is sent.
		const posts = []; page.on("request", r => { if (r.method() === "POST" && /\/api\/(foryou|send|agent)/.test(r.url())) posts.push(r.url()); });
		for (const r of rows) {
			await page.evaluate(() => { const i = document.getElementById("input"); i.value = ""; });
			const sel = r.kind === "ask" ? `[data-live="${r.id}"]` : `[data-strip-card="${r.id}"]`;
			if (layout === "iPad") { await page.locator(sel).first().evaluate(e => { e.tabIndex = e.tabIndex < 0 ? 0 : e.tabIndex; e.focus(); }); await page.keyboard.press("Enter"); }
			else await page.locator(`${sel} p`).first().click();
			assert.equal(await page.inputValue("#input"), r.text, `${layout} ${r.kind}: its text in the input`);
			assert.equal(await page.locator("#memoryView:not([hidden]), .actions:not([hidden])").count(), 0, "no popup or Memory view");
		}
		assert.deepEqual(posts, [], "nothing sent");
		await page.evaluate(r => { forYou.live = r.filter(x => x.kind === "ask").map(x => ({ id: x.id, who: x.who, verb: x.verb })); renderLive(); }, rows);
		// A tap on a card the Mac already closed: the hub answers 409 "This card was already answered". No line is left behind.
		await page.route("**/api/foryou/**", r => r.fulfill({ status: 409, contentType: "application/json", body: JSON.stringify({ error: "This card was already answered" }) }));
		await page.locator('[data-strip-card="c1"] [data-x]').click();
		await page.locator('[data-live="a2"] [data-x]').click();
		await page.waitForTimeout(400);
		assert.doesNotMatch(await page.evaluate(() => document.body.innerText), /already answered/, "no leftover line");
	});
}
