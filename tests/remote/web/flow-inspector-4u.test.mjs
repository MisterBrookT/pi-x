// @area ui-phone @speed pr
// @passes-on-base test repair (12-09): the code changed on purpose or the test's setup was stale (CHANGELOG 2026-12-09)
// brook 2026-12-08: "4u items don't show in the inspector." The 4u strip moved into the inspector (docs/workspace.md build
// step 5), but it drew only in the 4u session and only from that session's screen, which the live hub often leaves empty.
// "Fix the cause so the open 4u items are visible in the inspector in every session. Tap an item to act, as in the strip.
// Test it on iPad and iPhone."
import test from "node:test";
import assert from "node:assert/strict";
import { launch, settle, startFakeHub, STATE } from "../../helpers/ui-net.mjs";

const { remoteAppHtml } = await import("../../../plugins/remote/web/build.ts");
// brook 2026-12-11: the item names come from the shared base fixture (phi #246 renamed them), so they cannot drift.
const title = id => STATE.foryou.pending.find(i => i.id === id).title;
const LAYOUTS = { iphone: { width: 402, height: 874, mobile: true }, ipad: { width: 1180, height: 820, mobile: true } };

for (const vp of Object.keys(LAYOUTS)) test(`4u in the inspector (${vp} ${LAYOUTS[vp].width}): every session lists the open items; a tap puts one in the box`, async t => {
	const hub = await startFakeHub(remoteAppHtml);
	for (const s of Object.values(hub.state.details)) delete s.screen; // the live hub: no foryou screen row
	const browser = await launch();
	t.after(async () => { await browser.close(); await hub.close(); });
	const v = LAYOUTS[vp];
	const ctx = await browser.newContext({ viewport: { width: v.width, height: v.height }, hasTouch: v.mobile, reducedMotion: "reduce", colorScheme: "light", locale: "en-US" });
	const page = await ctx.newPage(), errors = [];
	page.on("pageerror", e => errors.push(e.message));
	await page.clock.setFixedTime(new Date(STATE.now));
	await page.addInitScript(() => { localStorage.phiRemoteSession = "work"; localStorage.phiStripFold = "0"; });
	await page.goto(`${hub.base}/#token=${"t".repeat(32)}`);
	await settle(page);
	for (const sid of ["work", "phi-foryou"]) {
		await page.evaluate(id => open(id), sid); await settle(page);
		await page.evaluate(() => ws.toggleInspector(true)); await settle(page);
		const sec = page.locator("#inspector #inspFy");
		assert.equal(await sec.isVisible(), true, `the 4u section shows in ${sid}`);
		assert.ok((await sec.textContent()).includes(title("i2")), sid);
		assert.ok((await sec.textContent()).includes(title("i3")), sid);
	}
	await page.evaluate(() => open("work")); await settle(page);
	await page.evaluate(() => ws.toggleInspector(true)); await settle(page);
	await page.locator('#inspFy [data-strip-card="i2"] p').click(); await settle(page);
	assert.ok((await page.inputValue("#input")).includes(title("i2")), "a tap puts the item in the message box");
	assert.deepEqual(errors, []);
});
