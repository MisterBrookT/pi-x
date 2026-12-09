// @area 4u @speed pr
// @passes-on-base setup only: an unused empty inbox.jsonl is no longer written (old-file migration deleted)
// brook 11-10 (via 4u): "for you and subagents change their shortcut, 4u items use down arrow, because that's more frequent."
// iPad (1180x820) with a hardware keyboard: ↓ on the empty composer selects the 4u strip's first item; ↓ with text does not.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addLive } from "../../plugins/foryou/live-strip.ts";
import { forYouHub, forYouRelayAllowed } from "../../plugins/foryou/hub.ts";
import { startRemoteHub } from "../../plugins/remote/hub/remote-hub.ts";
import { registerHubPlugin } from "../../plugins/core/hub-plugin.ts";

test("iPad 1180: ↓ on the empty composer selects the 4u strip's first item; ↓ with text stays in the input", async (t) => {
	const { chromium } = await import("playwright");
	const d = mkdtempSync(join(tmpdir(), "fy-down-")); mkdirSync(join(d, "memory")); 	addLive(d, { source: "WeChat: Noel", sourceKey: "wechat:k", why: "Noel asks for the CSV" });
	addLive(d, { source: "Feishu: G", sourceKey: "feishu:g", why: "G wants the deck" });
	const token = "k".repeat(32);
	const hub = await startRemoteHub({ token, port: 0, home: d, plugins: [forYouHub({ dir: d })] });
	registerHubPlugin("foryou", forYouHub({ dir: d }), forYouRelayAllowed);
	const browser = await chromium.launch();
	t.after(async () => { await browser.close(); await hub.close(); });
	const base = `http://127.0.0.1:${hub.port}`, h = { authorization: `Bearer ${token}` };
	await fetch(`${base}/agent/phi-foryou`, { method: "PUT", headers: h, body: JSON.stringify({ name: "4u", named: true, cwd: d, busy: false, messages: [{ id: "m", role: "assistant", text: "Morning chat" }] }) });
	const page = await browser.newPage({ viewport: { width: 1180, height: 820 }, hasTouch: true });
	const errors = []; page.on("pageerror", e => errors.push(e.message));
	await page.addInitScript(() => { localStorage.phiRemoteSession = "phi-foryou"; localStorage.phiFyView = "chat"; });
	await page.goto(`${base}/#token=${token}`);
	await page.locator("#liveStrip .lv").nth(1).waitFor({ state: "attached" }); /* brook 11-26: the strip lives in the inspector; ↓ opens it */
	const cur = () => page.locator("#liveStrip .lv-cur").count();
	await page.locator("#input").fill("draft"); await page.locator("#input").focus();
	await page.keyboard.press("ArrowDown");
	assert.equal(await cur(), 0, "↓ with text in the input does not enter the strip");
	assert.equal(await page.locator("#input").inputValue(), "draft");
	await page.locator("#input").fill(""); await page.locator("#input").focus();
	await page.keyboard.press("ArrowDown");
	await page.waitForFunction(() => document.querySelector("#liveStrip .lv-cur"));
	const first = await page.locator("#liveStrip .lv").first().getAttribute("data-row");
	assert.equal(await page.locator("#liveStrip .lv-cur").getAttribute("data-row"), first, "the first item is selected");
	assert.deepEqual(errors, []);
});
