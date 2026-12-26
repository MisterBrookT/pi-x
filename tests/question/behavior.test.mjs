// @area tools @speed pr
// tools 2026-12-26: Settings > Behavior is gone; its one value stays in ~/.phi/config.json. The page must show no empty card.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";

import { setKnobs, tempKnobsHome } from "../helpers/knobs-file.mjs";
tempKnobsHome();
const { BROOK_ONLINE_MIN } = await import("../../plugins/shared/presence.ts");
const { subagentKnobs } = await import("../../plugins/subagents/defaults.ts");
const { readKnobs } = await import("../../plugins/shared/config.ts");

test("brook 11-11: no auto-pick timer; the 30-minute presence rule is fixed in code", () => { assert.equal(BROOK_ONLINE_MIN, 30); });

test("how long a finished subagent row stays still comes from config.json", () => {
	setKnobs(undefined); assert.equal(subagentKnobs(readKnobs()).closeAfterSeconds, 60);
	setKnobs({ subagents: { closeAfterSeconds: 300 } }); assert.equal(subagentKnobs(readKnobs()).closeAfterSeconds, 300);
	setKnobs(undefined);
});

let browser;
test.after(() => browser?.close());
for (const [layout, viewport] of [["iPhone", { width: 402, height: 874 }], ["iPad", { width: 1180, height: 820 }], ["monitor", { width: 1920, height: 1080 }]]) {
	test(`phone (${layout}): Settings has no Behavior card and no gap for it`, async t => {
		const { chromium } = await import("playwright");
		const { startRemoteHub } = await import("../../plugins/remote/hub/remote-hub.ts");
		const parts = new URL("../../plugins/question/hub.ts", import.meta.url), plugins = existsSync(parts) ? [(await import(parts.href)).hub] : [];
		const token = "b".repeat(32), hub = await startRemoteHub({ token, port: 0, plugins });
		browser ??= await chromium.launch();
		t.after(() => hub.close());
		const base = `http://127.0.0.1:${hub.port}`;
		await fetch(`${base}/agent/s1`, { method: "PUT", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify({ name: "work", named: true, cwd: "/tmp", busy: false, messages: [{ id: "u", role: "user", text: "hi" }] }) });
		const page = await browser.newPage({ viewport, hasTouch: true });
		t.after(() => page.close());
		const errors = []; page.on("pageerror", e => errors.push(e.message));
		await page.addInitScript(() => { localStorage.phiRemoteSession = "s1"; });
		await page.goto(`${base}/#token=${token}`);
		await page.getByText("hi", { exact: true }).waitFor();
		const asked = page.waitForResponse(r => r.url().endsWith("/api/behavior"), { timeout: 5000 }).catch(() => undefined);
		await page.evaluate(() => showAppearance());
		await asked; await page.waitForTimeout(300);
		assert.equal(await page.locator('#set-behavior:visible, [data-set-nav="behavior"]:visible, [data-behavior]:visible').count(), 0);
		assert.ok(await page.locator('[id^="set-"]:visible').count() > 0, "the other cards are there");
		await page.screenshot({ path: `.shots/behavior-${layout}.png` });
		assert.deepEqual(errors, []);
	});
}
