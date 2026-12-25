// @area 4u @speed pr
// @passes-on-base setup only: an unused empty inbox.jsonl is no longer written (old-file migration deleted)
// brook 2026-12-01: "Phone: a People list on the 4u page, searchable (keep it simple; one layout test per width per AGENTS.md)."
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { forYouHub, forYouRelayAllowed } from "../../plugins/foryou/hub.ts";
import { startRemoteHub } from "../../plugins/remote/hub/remote-hub.ts";
import { relayAllowed } from "../../plugins/remote/transports/cloudflare/relay-agent.ts";
import { registerHubPlugin } from "../../plugins/shared/hub-plugin.ts";
import { addPerson } from "../../plugins/foryou/people.ts";
import { useBrowser, newPage } from "../helpers/browser.mjs";

const browser = useBrowser();

test("GET /api/foryou/people passes the relay", () => {
	assert.ok(forYouRelayAllowed("/api/foryou/people", "GET"));
	registerHubPlugin("foryou", forYouHub({ dir: mkdtempSync(join(tmpdir(), "fy-ppl-")) }), forYouRelayAllowed);
	assert.ok(relayAllowed("/api/foryou/people", "GET"));
	assert.equal(forYouRelayAllowed("/api/foryou/people", "POST"), false);
});

for (const [layout, viewport, touch] of [["iPhone", { width: 402, height: 874 }, true], ["iPad", { width: 1180, height: 820 }, true], ["monitor", { width: 1920, height: 1080 }, false]]) {
	test(`${layout}: the 4u page top bar has People; the list shows rows and search narrows them`, async t => {
		void browser;
		const d = mkdtempSync(join(tmpdir(), "fy-ppl-")), token = "ppl-token-1234567890abcdef";
				addPerson({ name: "Rook", aliases: ["司马青云", "ou_0123456789abcdef0123456789abcdef"], background: "Orion teammate: data sources and backtests.", last_at: "2026-11-05", last_note: "Feishu: v4 endpoint" }, d);
		addPerson({ name: "阿虎", aliases: ["wxid_testfriend01"], background: "One of brook's best friends." }, d);
		const hub = await startRemoteHub({ token, port: 0, home: d, plugins: [forYouHub({ dir: d })] });
		t.after(() => hub.close());
		const page = await newPage(t, { viewport, hasTouch: touch, isMobile: layout === "iPhone" });
		const errors = []; page.on("pageerror", e => errors.push(e.message));
		await page.goto(`http://127.0.0.1:${hub.port}/#token=${token}`);
		await page.evaluate(() => { setForYou(true); renderForYou(); });
		await page.locator("#forYouPage header [data-fy-people]").click();
		await page.locator(".ppl-row").nth(1).waitFor();
		assert.equal(await page.locator("#sheetTitle").textContent(), "People");
		assert.match(await page.locator(".ppl-row").first().textContent(), /Rook司马青云Orion teammate.*2026-11-05, Feishu: v4 endpoint/);
		assert.doesNotMatch(await page.locator(".ppl-row").first().textContent(), /ou_0123/, "ids are for matching, not shown");
		await page.locator("#pplQ").fill("best friend");
		await page.waitForFunction(() => document.querySelectorAll(".ppl-row").length === 1);
		assert.match(await page.locator(".ppl-row").textContent(), /阿虎/);
		await page.locator("#pplQ").fill("nobody");
		await page.locator(".ppl-list .mem-hint", { hasText: "No one found." }).waitFor();
		const box = await page.locator("#pplQ").boundingBox();
		assert.ok(box.x >= 0 && box.x + box.width <= viewport.width, "search fits the width");
		assert.deepEqual(errors, []);
	});
}
