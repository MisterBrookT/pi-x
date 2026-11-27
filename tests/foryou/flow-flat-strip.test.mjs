// @area 4u @speed deploy
// brook 11-10: "one flat list; each row is text plus x. Tap/Enter puts the text in the input. x removes the row.
// No buttons, statuses, line groups or avatars. Mac and phone render the same screen-state model."
// The Mac strip lines and the phone rows (390 and 1180 wide) come from one forYouStrip() part, row for row.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import { startRemoteHub } from "../../plugins/remote/hub/remote-hub.ts";
import { addItem, removeItem } from "../../plugins/foryou/items.ts";
import { forYouStrip, stripPartLines } from "../../plugins/foryou/for-you-list.ts";

const dir = mkdtempSync(join(tmpdir(), "fy-flat-strip-"));
writeFileSync(join(dir, "inbox.jsonl"), "");
const a = addItem({ text: "Parker: confirm the Thursday demo", source: "Feishu · Parker" }, dir);
addItem({ text: "WISE talk: waiting on host", source: "Gmail" }, dir);
const c = addItem({ text: "Gone row", source: "Gmail" }, dir);
removeItem(c.id, "test", dir);
const part = forYouStrip(dir);

test("Mac: the strip is the flat list, text only, no groups or statuses", () => {
	assert.deepEqual(part.rows.map(r => r.text).sort(), ["Parker: confirm the Thursday demo", "WISE talk: waiting on host"]);
	const lines = stripPartLines(part).join("\n");
	assert.match(lines, /Parker: confirm the Thursday demo/);
	assert.match(lines, /WISE talk: waiting on host/);
	assert.doesNotMatch(lines, /Overdue|Today|Older|urgent|due |on it|Do it|Gone row/);
});

for (const width of [390, 1180]) {
	test(`phone ${width}: same rows as the Mac, each text + x; tap fills the input; x removes`, async t => {
		const token = "f".repeat(32), hub = await startRemoteHub({ token, port: 0 }), browser = await chromium.launch();
		t.after(async () => { await browser.close(); await hub.close(); });
		const base = `http://127.0.0.1:${hub.port}`;
		await fetch(`${base}/agent/pix-foryou`, { method: "PUT", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify({ name: "4u", cwd: "/tmp", busy: false, messages: [{ id: "1-1", role: "assistant", text: "flat strip" }], screen: [{ kind: "foryou", foryou: part }] }) });
		const page = await (await browser.newContext({ viewport: { width, height: 844 }, hasTouch: true })).newPage();
		await page.addInitScript(() => { localStorage.pixWs = JSON.stringify({ insp: true }); /* brook 11-26: these rows live in the inspector now */ localStorage.pixRemoteSession = "pix-foryou"; localStorage.pixFyChat = "1"; });
		await page.goto(`${base}/#token=${token}`); await page.getByText("flat strip").waitFor();
		await page.locator("#liveStrip .fy-row").first().waitFor();
		const got = await page.evaluate(() => [...document.querySelectorAll("#liveStrip .fy-row")].map(e => ({ text: e.querySelector(".sr-t").textContent, buttons: [...e.querySelectorAll("button")].map(b => b.getAttribute("aria-label")), imgs: e.querySelectorAll("img,.fy-av").length })));
		assert.deepEqual(got.map(g => g.text), part.rows.map(r => r.text), "same rows, same order as the Mac");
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
