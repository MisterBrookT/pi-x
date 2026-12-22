// @area agents @speed pr
// brook 12-19 (/model roles tab, via desk): "Page model picker (Ctrl+L, Mac and phone): same three tabs, same file."
// At iPhone 402 and monitor 1920: open the picker, go to Roles, change worker's list, save, and models.yaml changes.
// brook 12-19 (via tools, page-1920.png showed worker with gemini-4-neon:low and :medium): "one row per model in a role;
// effort is set on that row." A model already in the role is marked `in list`; picking it edits that row, no second row.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startRemoteHub } from "../../plugins/remote/hub/remote-hub.ts";
import { modelRolesHub } from "../../plugins/model-roles/hub.ts";
import { readApplyStamp } from "../../plugins/shared/role-models.ts";
import { newPage, useBrowser } from "../helpers/browser.mjs";

const home = process.env.PHI_HOME, file = join(home, "models.yaml"), browser = useBrowser();
const SEEN = [{ provider: "phi-anthropic", id: "claude-opus-5-5", name: "Claude Opus 5.5", signed: true }, { provider: "phi-codex", id: "gpt-6.3-astra", name: "GPT 6.3 Astra", signed: true }, { provider: "antigravity-acp", id: "gemini-4-neon", name: "Gemini 4 Neon", signed: false }, { provider: "phi-anthropic", id: "claude-sonnet-5-5", name: "Claude Sonnet 5.5", signed: true }];
const initialRoles = `worker:
  - phi-anthropic/claude-opus-5-5:low
  - phi-codex/gpt-6.3-astra:medium
  - antigravity-acp/gemini-4-neon:low
`;
const token = "m".repeat(32);

for (const [layout, viewport, touch] of [["iPhone", { width: 402, height: 874 }, true], ["monitor", { width: 1920, height: 1080 }, false]]) {
	test(`${layout}: model sheet > Roles > worker: change, effort, reorder, save writes models.yaml`, async t => {
		void browser;
		mkdirSync(home, { recursive: true }); writeFileSync(file, initialRoles);
		const snapshot = (sid, models, scope = "{}") => writeFileSync(join(home, `models-seen-${sid}.json`), JSON.stringify({ scope, models }));
		snapshot("s1", SEEN.map(m => ({ ...m, eligible: true })));
		snapshot("s2", SEEN.map(m => ({ ...m, eligible: m.id === "claude-opus-5-5" })));
		snapshot("stale", SEEN.map(m => ({ ...m, eligible: true })), '{"patterns":[]}');
		const hub = await startRemoteHub({ token, port: 0, transports: [], plugins: [modelRolesHub()] });
		t.after(() => hub.close());
		const base = `http://127.0.0.1:${hub.port}`, headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
		const put = sid => fetch(`${base}/agent/${sid}`, { method: "PUT", headers, body: JSON.stringify({ name: sid, cwd: "/tmp", busy: false, model: { id: "phi-anthropic/claude-opus-5-5", name: "Opus" }, models: [{ id: "phi-anthropic/claude-opus-5-5", name: "Opus" }], thinking: "low", thinkingLevels: ["low", "high"], messages: [{ role: "user", text: "hi" }] }) });
		await put("s1");
		for (const sid of ["s2", "missing", "stale"]) {
			await put(sid);
			const r = await fetch(`${base}/api/model-roles/${sid}`, { method: "POST", headers, body: JSON.stringify({ role: "scout", list: [{ provider: "phi-codex", id: "gpt-6.3-astra" }] }) });
			assert.equal(r.status, 400, `${sid} cannot add Astra`);
		}
		assert.equal(readFileSync(file, "utf8"), initialRoles);
		const page = await newPage(t, { viewport, hasTouch: touch, isMobile: layout === "iPhone" }), errors = [];
		page.on("pageerror", e => errors.push(e.message));
		await page.goto(`${base}/#token=${token}`);
		await page.waitForSelector("#messages .msg");
		await page.evaluate(() => { if (current?.id !== "s1") return open("s1"); });
		await page.evaluate(() => openModel());
		await page.waitForSelector("#modelSheet:not([hidden])");
		await page.locator('[data-mr-tab="roles"]').click();
		const worker = page.locator('[data-mr-role="worker"]');
		await worker.waitFor();
		assert.match(await worker.textContent(), /phi-anthropic\/claude-opus-5-5:low.*antigravity-acp\/gemini-4-neon:low not signed in/);
		assert.equal(await page.locator("#modelList").isVisible(), false, "roles replaces the model list");
		await worker.click();
		await page.locator('[data-mr-change="0"]').click();
		assert.match(await page.locator('[data-mr-model="phi-codex/gpt-6.3-astra"]').textContent(), /in list/, "astra is already row 2");
		assert.doesNotMatch(await page.locator('[data-mr-model="phi-anthropic/claude-opus-5-5"]').textContent(), /in list/, "the row being changed is not marked");
		await page.locator("#mrQ").fill("sonnet");
		await page.locator('[data-mr-model="phi-anthropic/claude-sonnet-5-5"]').click();
		await page.locator('[data-mr-effort="0"]').selectOption("high");
		await page.locator('[data-mr-move="2:-1"]').click();
		await page.locator('[data-mr-remove="2"]').click();
		// worker is now sonnet:high, gemini:low. Adding gemini again edits its row instead of adding a second one.
		await page.locator('[data-mr-change="-1"]').click();
		await page.locator("#mrQ").fill("gemini");
		const gem = page.locator('[data-mr-model="antigravity-acp/gemini-4-neon"]');
		assert.match(await gem.textContent(), /in list/);
		await gem.click();
		await page.locator('[data-mr-effort="1"]').waitFor();
		assert.equal(await page.locator("[data-mr-effort]").count(), 2, "no second gemini row");
		assert.equal(await page.evaluate(() => document.activeElement?.dataset.mrEffort), "1", "gemini's effort is focused");
		await page.locator('[data-mr-effort="1"]').selectOption("medium");
		// A model not in the role is added as a new row.
		await page.locator('[data-mr-change="-1"]').click();
		await page.locator("#mrQ").fill("astra");
		await page.locator('[data-mr-model="phi-codex/gpt-6.3-astra"]').click();
		await page.locator("[data-mr-save]").click();
		await page.locator(".mr-note", { hasText: "Saved" }).waitFor();
		assert.match(readFileSync(file, "utf8"), /worker:\n {2}- phi-anthropic\/claude-sonnet-5-5:high\n {2}- antigravity-acp\/gemini-4-neon:medium\n {2}- phi-codex\/gpt-6.3-astra:medium\n/);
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
