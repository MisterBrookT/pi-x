// @area agents @speed pr
// brook 12-19 (/model roles tab, via desk): "Page model picker (Ctrl+L, Mac and phone): same three tabs, same file."
// At iPhone 402 and monitor 1920: open the picker, go to Roles, change worker's list, save, and models.yaml changes.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startRemoteHub } from "../../plugins/remote/hub/remote-hub.ts";
import { modelRolesHub } from "../../plugins/model-roles/hub.ts";
import { DEFAULT_MODELS_YAML, readApplyStamp } from "../../plugins/shared/role-models.ts";
import { newPage, useBrowser } from "../helpers/browser.mjs";

const home = process.env.PHI_HOME, file = join(home, "models.yaml"), browser = useBrowser();
const SEEN = [{ provider: "phi-anthropic", id: "claude-opus-5-5", name: "Claude Opus 5.5", signed: true }, { provider: "phi-codex", id: "gpt-6.3-astra", name: "GPT 6.3 Astra", signed: true }, { provider: "antigravity-acp", id: "gemini-4-neon", name: "Gemini 4 Neon", signed: false }];
const token = "m".repeat(32);

for (const [layout, viewport, touch] of [["iPhone", { width: 402, height: 874 }, true], ["monitor", { width: 1920, height: 1080 }, false]]) {
	test(`${layout}: model sheet > Roles > worker: change, effort, reorder, save writes models.yaml`, async t => {
		void browser;
		mkdirSync(home, { recursive: true }); writeFileSync(file, DEFAULT_MODELS_YAML); writeFileSync(join(home, "models-seen.json"), JSON.stringify({ models: SEEN }));
		const hub = await startRemoteHub({ token, port: 0, transports: [], plugins: [modelRolesHub()] });
		t.after(() => hub.close());
		const base = `http://127.0.0.1:${hub.port}`, headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
		await fetch(`${base}/agent/s1`, { method: "PUT", headers, body: JSON.stringify({ name: "chat", cwd: "/tmp", busy: false, model: { id: "phi-anthropic/claude-opus-5-5", name: "Opus" }, models: [{ id: "phi-anthropic/claude-opus-5-5", name: "Opus" }], thinking: "low", thinkingLevels: ["low", "high"], messages: [{ role: "user", text: "hi" }] }) });
		const page = await newPage(t, { viewport, hasTouch: touch, isMobile: layout === "iPhone" }), errors = [];
		page.on("pageerror", e => errors.push(e.message));
		await page.goto(`${base}/#token=${token}`);
		await page.waitForSelector("#messages .msg");
		await page.evaluate(() => openModel());
		await page.waitForSelector("#modelSheet:not([hidden])");
		await page.locator('[data-mr-tab="roles"]').click();
		const worker = page.locator('[data-mr-role="worker"]');
		await worker.waitFor();
		assert.match(await worker.textContent(), /phi-anthropic\/claude-opus-5-5:low.*antigravity-acp\/gemini-4-neon:low not signed in/);
		assert.equal(await page.locator("#modelList").isVisible(), false, "roles replaces the model list");
		await worker.click();
		await page.locator('[data-mr-change="0"]').click();
		await page.locator("#mrQ").fill("astra");
		await page.locator('[data-mr-model="phi-codex/gpt-6.3-astra"]').click();
		await page.locator('[data-mr-effort="0"]').selectOption("high");
		await page.locator('[data-mr-move="2:-1"]').click();
		await page.locator('[data-mr-remove="2"]').click();
		await page.locator('[data-mr-change="-1"]').click();
		await page.locator("#mrQ").fill("gemini");
		await page.locator('[data-mr-model="antigravity-acp/gemini-4-neon"]').click();
		await page.locator("[data-mr-signin]").waitFor();
		await page.locator("[data-mr-use]").click();
		await page.locator("[data-mr-save]").click();
		await page.locator(".mr-note", { hasText: "Saved" }).waitFor();
		assert.match(readFileSync(file, "utf8"), /worker:\n {2}- phi-codex\/gpt-6.3-astra:high\n {2}- antigravity-acp\/gemini-4-neon:low\n {2}- antigravity-acp\/gemini-4-neon:medium\n/);
		assert.equal(readApplyStamp().role, "worker");
		const box = await page.locator("[data-mr-save]").boundingBox(), sel = await page.locator('[data-mr-effort="0"]').boundingBox();
		assert.ok(box.x >= 0 && box.x + box.width <= viewport.width && sel.x + sel.width <= viewport.width, "fits the width");
		if (layout === "iPhone") assert.ok((await page.locator('[data-mr-remove="0"]').boundingBox()).height >= 44, "big touch targets");
		await page.screenshot({ path: join(process.env.SHOTS ?? ".shots", `page-${viewport.width}.png`) });
		// Tab toggles back to Models where a keyboard exists.
		if (!touch) { await page.keyboard.press("Tab"); assert.equal(await page.locator("#modelList").isVisible(), true); }
		assert.deepEqual(errors, []);
	});
}
