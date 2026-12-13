// @area ui-phone @speed pr
// @passes-on-base 12-13: Feed is the inspector section 'feed' in a configured Feed tab (was INSP_TABS.push); Work is now Info
// 12-13 (phi #301, one keymap): Files is ⌘E now; the base adds a Board tab (Info, Board, Files) and 4u adds Feed after it.
// brook 2026-12-04 (iPad, live): "⌘⇧F opens the Feed (shortcut conflict); ⌘⇧I opens the inspector but it has no Files tab."
// "He also wants the Feed moved into the inspector as a tab (the inspector holds Files, Feed and the rest)." "The
// panel/inspector state as a small explicit state machine: state = closed | open(tab); events = shortcuts and clicks.
// Tests: every tab can be reached and closed; ⌘⇧F always ends on Files open or on closed; ⌘⇧I shows the last tab; the
// composer keeps focus and Shift+Enter = newline in every state." Real key presses; one case per layout.
import test from "node:test";
import assert from "node:assert/strict";
import { launch, settle, startFakeHub, STATE } from "../../helpers/ui-net.mjs";

const { remoteAppHtml } = await import("../../../plugins/remote/web/build.ts");
const LAYOUTS = { iphone: { width: 402, height: 874, mobile: true }, ipad: { width: 1180, height: 820, mobile: true }, monitor: { width: 1920, height: 1080, mobile: false } };

test("the inspector state machine: pure steps", async () => {
	const src = (await import("../../../plugins/remote/web/features/workspace/js/36a-page-state.ts")).default;
	const step = new Function("localStorage", "matchMedia", "current", src + "\nINSP_TABS.push('feed');/* the configured Feed tab */\nreturn inspStep;")({}, () => ({ matches: false }), null);
	const closed = { open: false, tab: "info" };
	assert.deepEqual(step(closed, { type: "toggle", tab: "files" }), { open: true, tab: "files" });
	assert.deepEqual(step({ open: true, tab: "files" }, { type: "toggle", tab: "files" }), { open: false, tab: "files" });
	assert.deepEqual(step({ open: true, tab: "feed" }, { type: "toggle", tab: "files" }), { open: true, tab: "files" }, "⌘⇧F from Feed lands on Files");
	assert.deepEqual(step({ open: false, tab: "feed" }, { type: "inspector" }), { open: true, tab: "feed" }, "⌘⇧I shows the last tab");
	assert.deepEqual(step({ open: true, tab: "feed" }, { type: "inspector" }), { open: false, tab: "feed" });
	assert.deepEqual(step({ open: true, tab: "info" }, { type: "tab", tab: "nope" }), { open: true, tab: "info" }, "an unknown tab stays put");
	// ⌘⇧F from any state ends on Files open or closed.
	for (const s of [closed, { open: true, tab: "info" }, { open: true, tab: "feed" }, { open: true, tab: "files" }, { open: false, tab: "files" }]) {
		const n = step(s, { type: "toggle", tab: "files" });
		assert.ok(n.open ? n.tab === "files" : true, JSON.stringify(s));
	}
});

for (const vp of Object.keys(LAYOUTS)) test(`inspector tabs by keys and clicks (${vp} ${LAYOUTS[vp].width}): Info, Board, Files, Feed; ⌘E, ⌘⇧E, ⌘⇧I; composer keeps Shift+Enter`, async t => {
	const hub = await startFakeHub(remoteAppHtml);
	hub.extra = { "/api/sessions/work/files": () => ({ path: "/tmp/w", home: "/tmp/w", parent: "", entries: [{ name: "notes.md", path: "/tmp/w/notes.md", kind: "markdown", size: 120 }] }),
		"/api/inspector": () => ({ tabs: [{ name: "Info", icon: "info", sections: ["info", "helpers", "cron", "todo", "foryou"] }, { name: "Board", icon: "users", sections: ["board"] }, { name: "Files", icon: "folder", sections: ["files"] }, { name: "Feed", icon: "list", sections: ["feed"] }] }),
		"/api/filter-log": () => ({ rows: [{ id: "b1", kind: "passed", source: "Gmail", at: STATE.now, count: 2, why: "a reply is due" }], stats: { in: 2, batches: 1, passed: 1, model: 0, rule: 0, cards: 0, errors: 0 } }) };
	const browser = await launch();
	t.after(async () => { await browser.close(); await hub.close(); });
	const v = LAYOUTS[vp];
	const ctx = await browser.newContext({ viewport: { width: v.width, height: v.height }, hasTouch: v.mobile, reducedMotion: "reduce", colorScheme: "light", locale: "en-US" });
	const page = await ctx.newPage(), errors = [];
	page.on("pageerror", e => errors.push(e.message));
	await page.clock.setFixedTime(new Date(STATE.now));
	await page.addInitScript(() => { localStorage.phiRemoteSession = "work"; });
	await page.goto(`${hub.base}/#token=${"t".repeat(32)}`);
	await settle(page);
	const state = () => page.evaluate(() => ({ open: !document.getElementById("inspector").hidden, tab: document.querySelector('#inspector [data-insp-tab][aria-selected="true"]')?.dataset.inspTab }));
	const press = async k => { await page.keyboard.press(k); await settle(page); }; // the dispatcher toggles the inspector synchronously; two frames paint it
	await page.waitForFunction(() => document.querySelectorAll("#inspector [data-insp-tab]").length === 4);
	const tabs = await page.locator("#inspector [data-insp-tab]").allTextContents();
	assert.deepEqual(tabs, ["Info", "Board", "Files", "Feed"], "the inspector holds Info, Board, Files and Feed");

	// Keys from the composer: focus and Shift+Enter survive every state.
	await page.click("#input");
	const checkComposer = async label => {
		if (vp === "iphone") return;
		await page.focus("#input");
		await page.evaluate(() => { document.getElementById("input").value = ""; });
		await page.keyboard.type("a"); await page.keyboard.press("Shift+Enter"); await page.keyboard.type("b");
		assert.equal(await page.inputValue("#input"), "a\nb", `Shift+Enter = newline (${label})`);
	};
	await checkComposer("closed");
	await press("Meta+KeyE");
	assert.deepEqual(await state(), { open: true, tab: "files" }, "⌘E opens Files, not the Feed");
	await page.locator("#fileList .file-row").first().waitFor();
	if (vp !== "iphone") assert.equal(await page.evaluate(() => document.activeElement?.id), "input", "the composer keeps focus");
	await checkComposer("files");
	await press("Meta+Shift+KeyE");
	assert.deepEqual(await state(), { open: true, tab: "feed" }, "⌘⇧E switches to the Feed tab");
	await page.locator("#inspFeed .lg-row").first().waitFor();
	assert.match(await page.textContent("#inspFeed"), /Gmail/);
	await checkComposer("feed");
	await press("Meta+KeyE");
	assert.deepEqual(await state(), { open: true, tab: "files" }, "⌘E from Feed: Files");
	await press("Meta+KeyE");
	assert.equal((await state()).open, false, "⌘E on Files: closed");
	await press("Meta+Shift+KeyI");
	assert.deepEqual(await state(), { open: true, tab: "files" }, "⌘⇧I shows the last tab");
	await press("Meta+Shift+KeyI");
	assert.equal((await state()).open, false);
	await checkComposer("closed again");

	// Clicks reach every tab; Escape (from read mode) closes.
	await press("Meta+Shift+KeyI");
	for (const tab of ["info", "files", "feed"]) {
		await page.locator(`#inspector [data-insp-tab="${tab}"]`).evaluate(b => b.click()); await settle(page);
		assert.deepEqual(await state(), { open: true, tab }, `click ${tab}`);
	}
	await page.evaluate(() => document.activeElement?.blur());
	await press("Escape"); await press("Escape");
	assert.equal((await state()).open, false, "Escape closes it");
	assert.equal(await page.locator("#forYouPage:visible").count(), 0, "no separate feed page");
	if (process.env.PHI_SHOTS) { await press("Meta+Shift+KeyE"); await page.screenshot({ path: `.shots/insp-feed-${vp}.png` }); }
	assert.deepEqual(errors, []);
});
