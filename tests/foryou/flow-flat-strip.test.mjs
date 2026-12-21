// @area 4u @speed pr @deploy
// @passes-on-base setup only: an unused empty inbox.jsonl is no longer written (old-file migration deleted)
// The 4u phone smoke of the deploy set (pre-commit, touched areas) (iPad 1180, iPhone 390); the Mac half is in flow-strip.test.mjs (brook 11-27).
// brook 11-10: "one flat list; each row is text plus x. Tap/Enter puts the text in the input. x removes the row.
// No buttons, statuses, line groups or avatars. Mac and phone render the same screen-state model."
// The Mac strip lines and the phone rows (390 and 1180 wide) come from one forYouStrip() part, row for row.
import { openInspector } from "../helpers/inspector.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import { startRemoteHub } from "../../plugins/remote/hub/remote-hub.ts";
import { addItem, removeItem } from "../../plugins/foryou/items.ts";
import { forYouStrip } from "../../plugins/foryou/for-you-list.ts";

const dir = mkdtempSync(join(tmpdir(), "fy-flat-strip-"));
const a = addItem({ text: "Parker: confirm the Thursday demo", source: "Feishu · Parker" }, dir, undefined, { kind: "direct-prompt" });
addItem({ text: "WISE talk: waiting on host", source: "Gmail" }, dir, undefined, { kind: "direct-prompt" });
const c = addItem({ text: "Gone row", source: "Gmail" }, dir, undefined, { kind: "direct-prompt" });
removeItem(c.id, "test", dir);
const part = forYouStrip(dir);

for (const width of [390, 1180]) {
	test(`phone ${width}: same rows as the Mac, each text + x; tap fills the input; x removes`, async t => {
		const token = "f".repeat(32), hub = await startRemoteHub({ token, port: 0 }), browser = await chromium.launch();
		t.after(async () => { await browser.close(); await hub.close(); });
		const base = `http://127.0.0.1:${hub.port}`;
		await fetch(`${base}/agent/phi-foryou`, { method: "PUT", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify({ name: "4u", cwd: "/tmp", busy: false, messages: [{ id: "1-1", role: "assistant", text: "flat strip" }], screen: [{ kind: "foryou", foryou: part }] }) });
		const page = await (await browser.newContext({ viewport: { width, height: 844 }, hasTouch: true })).newPage();
		await page.addInitScript(() => { localStorage.phiWs = JSON.stringify({ insp: true }); /* brook 11-26: these rows live in the inspector now */ localStorage.phiRemoteSession = "phi-foryou"; localStorage.phiFyChat = "1"; });
		await page.goto(`${base}/#token=${token}`); await page.getByText("flat strip").waitFor(); await openInspector(page);
		await page.locator("#liveStrip .fy-row").first().waitFor();
		const got = await page.evaluate(() => [...document.querySelectorAll("#liveStrip .fy-row")].map(e => ({ text: e.querySelector(".sr-t").textContent.slice((e.querySelector(".sr-from")?.textContent ?? "").length), buttons: [...e.querySelectorAll("button")].map(b => b.getAttribute("aria-label")), imgs: e.querySelectorAll("img,.fy-av").length })));
		assert.deepEqual(got.map(g => g.text), part.rows.map(r => r.text), "same rows, same order as the Mac");
		// brook 12-10 (#4): each row leads with where it came from (fromLabel).
		assert.deepEqual(await page.locator("#liveStrip .fy-row .sr-from").allTextContents(), part.rows.map(r => r.from));
		for (const g of got) { assert.deepEqual(g.buttons, ["Close"], "x only"); assert.equal(g.imgs, 0, "no avatar"); }
		await page.locator(`[data-strip-card="${a.id}"] .sr-t`).click();
		// brook 11-13: it lands as a chip (same text as the Mac input, chipLabel), with a space for his own words.
		assert.equal(await page.inputValue("#input"), "◈ 4u  Parker: confirm the Thursday demo ");
		await page.screenshot({ path: `.shots/4u-chip-${width}.png` });
		const req = page.waitForRequest(r => r.method() === "POST" && r.url().includes(`/api/foryou/${a.id}/dismiss`));
		await page.locator(`[data-strip-card="${a.id}"] [data-x]`).click();
		await req;
		assert.equal(await page.locator(`[data-strip-card="${a.id}"]`).count(), 0, "x hides the row at once");
	});
}
