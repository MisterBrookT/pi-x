// @area ui-phone @speed pr
// brook 2026-12-13: the inspector showed a small header '4u' and right under it a fold button '4u 27 ⌄', 4u twice.
// Rule: on a wide screen with a fine pointer the inspector's 4u section has one header, its own h2: no fold button, no
// count, never folded, every row shown (even after a fold tap on another device). Phone widths keep the fold (flow-inspector-4u).
import test from "node:test";
import assert from "node:assert/strict";
import { launch, settle, startFakeHub, STATE } from "../../helpers/ui-net.mjs";

const { remoteAppHtml } = await import("../../../plugins/remote/web/build.ts");

test("4u in the inspector (monitor 1920): one header, no fold, no count, every row", async t => {
	const hub = await startFakeHub(remoteAppHtml);
	const browser = await launch();
	t.after(async () => { await browser.close(); await hub.close(); });
	const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 }, reducedMotion: "reduce", colorScheme: "light", locale: "en-US" });
	const page = await ctx.newPage(), errors = [];
	page.on("pageerror", e => errors.push(e.message));
	await page.clock.setFixedTime(new Date(STATE.now));
	await page.addInitScript(() => { localStorage.phiRemoteSession = "work"; localStorage.phiStripFold = "1"; });
	await page.goto(`${hub.base}/#token=${"t".repeat(32)}`);
	await settle(page);
	await page.evaluate(() => ws.toggleInspector(true)); await settle(page);
	const r = await page.evaluate(() => { const s = document.getElementById("inspFy"), m = fyStrip();
		return { shown: !!s && !s.hidden, h2: [...s.querySelectorAll("h2")].map(h => h.textContent.trim()), fold: s.querySelectorAll("[data-lv-fold], .lv-fold").length,
			rows: s.querySelectorAll("[data-row]").length, want: (m?.rows || []).length, text: s.textContent }; });
	assert.equal(r.shown, true);
	assert.deepEqual(r.h2, ["4u"], "one header");
	assert.equal(r.fold, 0, "no fold button");
	assert.ok(r.want > 0 && r.rows === r.want, `every row (${r.rows}/${r.want})`);
	assert.doesNotMatch(r.text.replace(/^\s*4u/, ""), /^\s*4u \d/, "no count under the header");
	assert.deepEqual(errors, []);
});
