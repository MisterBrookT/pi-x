// @area ui-phone @speed pr
// repo split 3b (2026-12-10): the 4u steps of the base behaviour net, moved here from phi.
// brook 11-10: "yes, but can we add tests. so that migrating guarantee, ui behavior not changed?"
// Safety net, part 3: the main things a hand does, on iPhone 390 / iPad 1180 / Mac 1440, against the frozen fake state.
// Each script asserts the DOM result and the request the page sent; console errors must be zero throughout.
import test from "node:test";
import assert from "node:assert/strict";
import { VIEWPORTS, launch, openPage, settle, startFakeHub } from "../../helpers/ui-net.mjs";

const { remoteAppHtml } = await import("../../../plugins/remote/web/build.ts");
const posts = (hub, re) => hub.calls.filter(c => c.method === "POST" && re.test(c.path));

for (const vp of Object.keys(VIEWPORTS)) {
	test(`behaviour unchanged (${vp} ${VIEWPORTS[vp].width}): 4u, ×, strip`, async t => {
		const hub = await startFakeHub(remoteAppHtml), browser = await launch();
		t.after(async () => { await browser.close(); await hub.close(); });
		const phone = vp === "iphone";

		await t.test("open 4u: the row opens the 4u session in its chat", async () => {
			const { page, errors, ctx } = await openPage(browser, hub, vp, { session: "work", storage: { phiFyView: "chat", phiLiveFold: "0" } });
			if (phone) { await page.evaluate(() => setDrawer(true)); await settle(page, 300); }
			assert.equal((await page.textContent("#sessions .row[data-id=phi-foryou] .row-count")).trim(), "3");
			await page.click("#sessions .row[data-id=phi-foryou]"); await settle(page);
			assert.equal(await page.textContent("#title"), "4u");
			assert.ok(await page.evaluate(() => document.body.classList.contains("fy-chatmode")));
			assert.equal(await page.locator("#fyFeed").count(), 0, "repo split 1b (brook 12-10): 4u is its chat; the in-chat feed view is gone");
			assert.deepEqual(errors, []); await ctx.close();
		});

		await t.test("× on a strip row removes it at once and dismisses on the Mac", async () => {
			const { page, errors, ctx } = await openPage(browser, hub, vp, { session: "phi-foryou", storage: { phiFyView: "chat", phiLiveFold: "0", phiWs: JSON.stringify({ insp: true }) /* brook 11-26: the 4u strip lives in the inspector */ } });
			const n0 = await page.locator("#liveStrip [data-row]").count();
			assert.equal(n0, 3);
			await page.click('#liveStrip [data-strip-card="i2"] [data-x]'); await settle(page, 300);
			assert.equal(await page.locator('#liveStrip [data-strip-card="i2"]').count(), 0);
			assert.ok(posts(hub, /\/api\/foryou\/i2\/dismiss$/).length >= 1, "dismiss sent");
			assert.deepEqual(errors, []); await ctx.close();
		});

		await t.test("the strip folds and unfolds", async () => {
			const { page, errors, ctx } = await openPage(browser, hub, vp, { session: "phi-foryou", storage: { phiFyView: "chat", phiLiveFold: "0", phiWs: JSON.stringify({ insp: true }) /* brook 11-26: the 4u strip lives in the inspector */ } });
			const fold = '#liveStrip [data-lv-fold]';
			// brook 2026-12-13: on a wide screen with a fine pointer the inspector's 4u section has no fold (flow-inspector-one-header-4u).
			if (!VIEWPORTS[vp].mobile) { assert.equal(await page.locator(fold).count(), 0, "no fold on the Mac"); assert.deepEqual(errors, []); await ctx.close(); return; }
			assert.equal(await page.getAttribute(fold, "aria-expanded"), "true");
			await page.click(fold); await settle(page, 300);
			// brook 11-20 (2026-11-20) "redesign the 4u data model to be minimal": no shared fold file; the tap stays on this device.
			assert.equal(posts(hub, /\/api\/foryou\/fold$/).length, 0, "no fold POST");
			assert.equal(await page.evaluate(() => localStorage.phiStripFold), "1", "kept on the phone");
			assert.deepEqual(errors, []); await ctx.close();
		});

	});
}
