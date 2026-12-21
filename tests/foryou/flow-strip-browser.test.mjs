// @area 4u @speed pr
// @passes-on-base setup only: an unused empty inbox.jsonl is no longer written (old-file migration deleted)
// 4u strip on the phone page (brook 11-27, test audit step 5: merged from four browser files; flow-flat-strip.test.mjs is the deploy-set smoke, one browser per file).
// from flow-strip-grow:
// brook 11-02 (iPad, 4u chat): with the card strip showing, a several-line draft hid the end of the last reply.
// from flow-live-strip-later:
// from flow-live-collapse:
// brook 11-04: the "N waiting" strip took most of the iPhone screen. Its header now folds the rows away.
// brook 11-09: the header is the Mac's "4u N" and the fold is the Mac's (ctrl+\\), so it is remembered on the Mac.
// from flow-phone-fold-stable:
// brook 2026-11-12: "Phone 4u card is unstable: he taps to open the popup, taps to close, then agent activity (tool runs,
// steps, new events) re-opens it by itself. Rule: the popup opens/closes ONLY on a user tap." Cause: every Mac snapshot
// carries the strip's folded flag as last drawn on the Mac; a snapshot sent before the Mac saw the tap overwrote it.
// brook 12-09: "Inside the inspector, show every 4u item, with no cap and no '+N more' row; it's the full view."
import { openInspector } from "../helpers/inspector.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { useBrowser } from "../helpers/browser.mjs";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startRemoteHub } from "../../plugins/remote/hub/remote-hub.ts";
import { forYouHub } from "../../plugins/foryou/hub.ts";
import { addItem, removeItem } from "../../plugins/foryou/items.ts";
import { forYouStrip, stripPartLines, readFolded } from "../../plugins/foryou/for-you-list.ts";
import { addLive } from "../helpers/fy-live.mjs";
import { dropLive, readLive, restoreLive, takeLive } from "../../plugins/foryou/live-strip.ts";

const browser = useBrowser();

{ // flow-strip-grow
const lastBottom = () => { const w = document.createTreeWalker(document.getElementById("messages"), 4); let n; while ((n = w.nextNode())) if (n.data.includes("LASTLINE")) { const r = document.createRange(); r.selectNodeContents(n); return r.getBoundingClientRect().bottom; } return -1; };
const stackTop = () => Math.min(...["#liveStrip", "#phoneWaits", "#input", "#form"].map(s => document.querySelector(s)).filter(e => e && e.closest("#form") /* brook 11-26: the strip may sit in the inspector */ && e.getBoundingClientRect().height > 0).map(e => e.getBoundingClientRect().top));

for (const [layout, viewport] of [["iPad", { width: 1180, height: 820 }], ["iPad 820", { width: 820, height: 1180 }]]) {
  test(`4u chat (${layout}): with the card strip, a 4-line draft keeps the last line of the last reply visible`, async t => {
    const d = mkdtempSync(join(tmpdir(), "fy-grow-")), token = "grow-token-1234567890abcdef";
    addItem({ text: "WISE: missed Day 1 talk, email organizers", source: "Feishu: WISE" }, d, undefined, { kind: "direct-prompt" });
    const hub = await startRemoteHub({ token, port: 0, home: d, plugins: [forYouHub({ dir: d, start: async () => {} })] });
    t.after(() => hub.close());
    const messages = Array.from({ length: 30 }, (_, i) => ({ id: "m" + i, role: i % 2 ? "assistant" : "user", text: `msg ${i} ` + "word ".repeat(60) }));
    messages.push({ id: "last", role: "assistant", text: "Summary:\n\n- one\n- two\n- LASTLINE" });
    await fetch(`http://127.0.0.1:${hub.port}/agent/phi-foryou`, { method: "PUT", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify({ name: "4u", named: true, cwd: d, busy: false, messages, footer: { waits: "news-running: Kestrel docs" } }) });
    const page = await browser.newPage({ viewport, hasTouch: true });
    await page.addInitScript(() => { localStorage.phiWs = JSON.stringify({ insp: true }); /* brook 11-26: these rows live in the inspector now */ localStorage.phiRemoteSession = "phi-foryou"; localStorage.phiFyView = "chat"; });
    await page.goto(`http://127.0.0.1:${hub.port}/#token=${token}`); await openInspector(page);
    await page.locator("#liveStrip [data-strip-card]").waitFor({ timeout: 12000 });
    // Below 1000 px the inspector is an overlay over the chat: brook closes it to type (the card was seen in it above).
    await page.evaluate(() => { if (inspOverlay()) ws.toggleInspector(false); });
    await page.getByText("LASTLINE").waitFor(); await page.waitForTimeout(400);
    await page.click("#input");
    // iPad: a finger on the chat a moment ago (the touch may end without touchend).
    await page.evaluate(() => { const c = document.getElementById("chat"); c.dispatchEvent(new Event("touchstart")); c.dispatchEvent(new Event("touchmove")); c.dispatchEvent(new Event("touchend")); });
    // The stray touch turned following off while the reader is still at the very end (seen on the iPad).
    await page.evaluate(() => { setFollow(false); const c = document.getElementById("chat"); c.scrollTop = c.scrollHeight; });
    // The strip comes and goes while typing (busy hides it, a new card brings it back).
    await page.evaluate(() => { const s = document.getElementById("liveStrip"); s.hidden = true; });
    for (let i = 0; i < 4; i++) { await page.keyboard.type(`line ${i} of the draft`); if (i < 3) await page.keyboard.press("Shift+Enter"); await page.waitForTimeout(120); }
    await page.evaluate(() => { const s = document.getElementById("liveStrip"); s.hidden = false; s.insertAdjacentHTML("beforeend", s.innerHTML); });
    await page.waitForTimeout(500);
    const [b, top] = await page.evaluate(([f, g]) => [eval(f)(), eval(g)()], [lastBottom.toString(), stackTop.toString()]);
    assert.ok(b > 0 && b <= top + 1, `last line bottom ${b} must be above the bottom stack ${top}`);
    await page.screenshot({ path: `.shots/fy-grow-${viewport.width}.png` });
  });
}
}

{ // flow-live-strip-later
const dir = () => { const d = mkdtempSync(join(tmpdir(), "fy-later-")); mkdirSync(join(d, "memory")); return d; };

for (const [layout, viewport] of [["iPhone", { width: 402, height: 874 }], ["iPad", { width: 1180, height: 820 }], ["monitor", { width: 1920, height: 1080 }]]) {
  test(`phone (${layout}): the scroll-to-latest ↓ never covers the live strip ×`, async (t) => {
    const d = dir();
    addLive(d, { source: "吴燕", sourceKey: "feishu:task", why: "Oak Yang assigns Kestrel skill task" });
    const token = "x".repeat(32);
    const hub = await startRemoteHub({ token, port: 0, home: d, plugins: [forYouHub({ dir: d })] });
    t.after(() => hub.close());
    const base = `http://127.0.0.1:${hub.port}`, h = { authorization: `Bearer ${token}` };
    const messages = Array.from({ length: 60 }, (_, i) => ({ id: "m" + i, role: i % 2 ? "assistant" : "user", text: "line " + i + " ".repeat(3) + "words ".repeat(30) }));
    await fetch(`${base}/agent/phi-foryou`, { method: "PUT", headers: h, body: JSON.stringify({ name: "4u", named: true, cwd: d, busy: false, messages }) });
    const page = await browser.newPage({ viewport, hasTouch: layout !== "monitor" });
    await page.addInitScript(() => { localStorage.phiWs = JSON.stringify({ insp: true }); /* brook 11-26: these rows live in the inspector now */ localStorage.phiRemoteSession = "phi-foryou"; localStorage.phiFyView = "chat"; });
    await page.goto(`${base}/#token=${token}`); await openInspector(page);
    page.setDefaultTimeout(8000);
    await page.locator("#liveStrip .lv").waitFor();
    await page.evaluate(() => { const c = document.getElementById("chat"); c.scrollTop = 0; setFollow(false); });
    await page.waitForTimeout(200);
    await page.evaluate(() => setFollow(false));
    const x = await page.locator('#liveStrip [aria-label="Close"]').boundingBox(), s = await page.locator("#liveStrip").boundingBox(), b = await page.locator("#toBottom").boundingBox();
    /* brook 11-26: the strip is in the inspector now; ↓ must not cover its × (no overlap). */assert.ok(b.x + b.width <= s.x + 1 || b.y >= s.y + s.height - 1 || b.y + b.height <= s.y + 1, `↓ does not cover the strip (↓ bottom ${b.y + b.height}, strip top ${s.y}, × at ${x.y})`);
    await page.screenshot({ path: `.shots/live-x-${layout}.png` });
    const closed = page.waitForResponse(r => r.url().includes("/api/foryou/live/") && r.request().method() === "POST");
    await page.locator('#liveStrip [aria-label="Close"]').click();
    await closed;
    // The Mac's 4u session re-sends its snapshot with the core-built foryou screen part (now empty) after the change.
    await fetch(`${base}/agent/phi-foryou`, { method: "PUT", headers: h, body: JSON.stringify({ name: "4u", named: true, cwd: d, busy: false, messages, screen: [{ kind: "foryou", foryou: forYouStrip(d) }] }) });
    await page.waitForFunction(() => document.getElementById("liveStrip").hidden);
  });
}
}

{ // flow-live-collapse
for (const [layout, viewport] of [["iPhone", { width: 402, height: 874 }], ["iPad", { width: 1180, height: 820 }], ["monitor", { width: 1920, height: 1080 }]]) {
	test(`live strip (${layout}): the 'N waiting' header folds the rows; remembered across reload; new arrivals stay folded; nothing dropped; keyboard works`, async t => {
		const d = mkdtempSync(join(tmpdir(), "fy-fold-")); mkdirSync(join(d, "memory")); 		for (let i = 0; i < 8; i++) addLive(d, { source: `WeChat: P${i}`, sourceKey: `wechat:p${i}`, why: `P${i} asks thing ${i}` });
		const token = "f".repeat(32), hub = await startRemoteHub({ token, port: 0, home: d, plugins: [forYouHub({ dir: d })] });
		t.after(() => hub.close());
		const base = `http://127.0.0.1:${hub.port}`, h = { authorization: `Bearer ${token}` };
		await fetch(`${base}/agent/phi-foryou`, { method: "PUT", headers: h, body: JSON.stringify({ name: "4u", named: true, cwd: d, busy: true, messages: [{ id: "m", role: "assistant", text: "Morning chat" }] }) });
		const page = await browser.newPage({ viewport, hasTouch: layout !== "monitor" });
		const errors = []; page.on("pageerror", e => errors.push(e.message));
		const posts = []; page.on("request", r => { if (r.method() === "POST" && r.url().includes("/api/foryou/")) posts.push(r.url()); });
		await page.addInitScript(() => { localStorage.phiWs = JSON.stringify({ insp: true }); /* brook 11-26: these rows live in the inspector now */ localStorage.phiRemoteSession = "phi-foryou"; localStorage.phiFyView = "chat"; });
		await page.goto(`${base}/#token=${token}`); await openInspector(page);
		const strip = page.locator("#liveStrip"), rows = strip.locator(".lv"), head = strip.locator("[data-lv-fold]");
		await rows.nth(7).waitFor(); /* brook 12-09: every row, no cap */
		// brook 2026-12-13: a wide fine-pointer screen has no fold in the inspector (flow-inspector-one-header-4u); the fold is a phone thing.
		if (layout === "monitor") { assert.equal(await head.count(), 0, "no fold on the monitor"); assert.deepEqual(errors, []); return; }
		assert.equal(await head.getAttribute("aria-expanded"), "true");
		await page.screenshot({ path: `.shots/live-fold-open-${layout}.png` });
		const open = (await strip.boundingBox()).height;

		await head.click();
		await page.waitForFunction(() => !document.querySelector("#liveStrip .lv"));
		assert.equal(await head.getAttribute("aria-expanded"), "false");
		assert.match((await head.textContent()).trim(), /^4u 8/);
		const shut = (await strip.boundingBox()).height;
		assert.ok(shut < 50 && shut < open / 2, `one compact row (${shut}px vs ${open}px)`);
		assert.equal(readLive(d).length, 8, "folding drops nothing");
		assert.deepEqual(posts, [], "brook 11-20: the phone fold is local; no shared marker file");
		await page.screenshot({ path: `.shots/live-fold-shut-${layout}.png` });

		// Remembered across a reload; a new arrival bumps the count but does not unfold.
		await page.reload(); await openInspector(page);
		await head.waitFor();
		assert.equal(await head.getAttribute("aria-expanded"), "false");
		addLive(d, { source: "WeChat: New", sourceKey: "wechat:new", why: "New asks now" });
		// The Mac's 4u session re-sends its snapshot with the core-built foryou screen part when the strip changes.
		await fetch(`${base}/agent/phi-foryou`, { method: "PUT", headers: h, body: JSON.stringify({ name: "4u", named: true, cwd: d, busy: true, messages: [{ id: "m", role: "assistant", text: "Morning chat" }], screen: [{ kind: "foryou", foryou: forYouStrip(d) }] }) });
		await page.waitForFunction(() => /^4u 9/.test(document.querySelector("[data-lv-fold]")?.textContent.trim() || ""), null, { timeout: 12000 });
		assert.equal(await rows.count(), 0, "a new arrival does not unfold the strip");

		// Keyboard: the header is a real button; Enter unfolds and shows every row again.
		await head.focus();
		await page.keyboard.press("Enter");
		// Like the real Mac: the fold changed the strip, so its snapshot is re-sent (the last one still said folded).
		await fetch(`${base}/agent/phi-foryou`, { method: "PUT", headers: h, body: JSON.stringify({ name: "4u", named: true, cwd: d, busy: true, messages: [{ id: "m", role: "assistant", text: "Morning chat" }], screen: [{ kind: "foryou", foryou: forYouStrip(d) }] }) });
		await page.waitForFunction(() => document.querySelectorAll("#liveStrip .lv").length === 9);
		assert.equal(await head.getAttribute("aria-expanded"), "true");
		assert.deepEqual(errors, []);
	});
}
}

{ // flow-phone-fold-stable
test("phone 4u strip: closed stays closed and open stays open across agent snapshots; every row shown", async t => {
	const d = mkdtempSync(join(tmpdir(), "fy-stable-")); mkdirSync(join(d, "memory"));
	for (let i = 0; i < 8; i++) addLive(d, { source: `WeChat: P${i}`, sourceKey: `wechat:p${i}`, why: `P${i} asks thing ${i}` });
	const token = "s".repeat(32), hub = await startRemoteHub({ token, port: 0, home: d, plugins: [forYouHub({ dir: d })] });
	t.after(() => hub.close());
	const base = `http://127.0.0.1:${hub.port}`, h = { authorization: `Bearer ${token}` };
	let n = 0;
	const push = (folded) => fetch(`${base}/agent/phi-foryou`, { method: "PUT", headers: h, body: JSON.stringify({ name: "4u", named: true, cwd: d, busy: true, messages: [{ id: "m", role: "assistant", text: "Working", tools: [{ id: `t${++n}`, name: "bash", label: `step ${n}` }] }], screen: [{ kind: "foryou", foryou: { ...forYouStrip(d), folded } }] }) });
	await push(false);
	const page = await browser.newPage({ viewport: { width: 402, height: 874 }, hasTouch: true });
	const errors = []; page.on("pageerror", e => errors.push(e.message));
	await page.addInitScript(() => { localStorage.phiWs = JSON.stringify({ insp: true }); /* brook 11-26: these rows live in the inspector now */ localStorage.phiRemoteSession = "phi-foryou"; localStorage.phiFyView = "chat"; });
	await page.goto(`${base}/#token=${token}`); await openInspector(page);
	const strip = page.locator("#liveStrip"), rows = strip.locator(".lv"), head = strip.locator("[data-lv-fold]");
	await rows.first().waitFor();
	assert.equal(await rows.count(), 8, "no cap in the inspector");
	assert.equal(await strip.getByText(/\+\d+ more/).count(), 0);
	await page.screenshot({ path: ".shots/fy-stable-open.png" });

	await head.click();
	await page.waitForFunction(() => !document.querySelector("#liveStrip .lv"));
	// Agent activity: snapshots that still carry the Mac's old (open) fold, plus a new item.
	for (let i = 0; i < 5; i++) { if (i === 2) addLive(d, { source: "WeChat: New", sourceKey: "wechat:new", why: "New asks" }); await push(false); await page.waitForTimeout(150); }
	assert.equal(await rows.count(), 0, "closed stays closed");
	assert.equal(await head.getAttribute("aria-expanded"), "false");

	await head.click();
	await rows.first().waitFor();
	for (let i = 0; i < 5; i++) { await push(true); await page.waitForTimeout(150); }
	assert.equal(await rows.count(), 9, "open stays open");
	assert.deepEqual(errors, []);
});
}

{ // brook 2026-12-09: "Inside the inspector, show every 4u item, with no cap and no '+N more' row; it's the full view."
test("inspector 4u (iPad): 12 items show 12 rows and no '+N more'", async t => {
	const d = mkdtempSync(join(tmpdir(), "fy-all-")); mkdirSync(join(d, "memory")); writeFileSync(join(d, "inbox.jsonl"), "");
	for (let i = 0; i < 12; i++) addLive(d, { source: `WeChat: P${i}`, sourceKey: `wechat:p${i}`, why: `P${i} asks thing ${i}` });
	const token = "a".repeat(32), hub = await startRemoteHub({ token, port: 0, home: d, plugins: [forYouHub({ dir: d })] });
	t.after(() => hub.close());
	const base = `http://127.0.0.1:${hub.port}`;
	await fetch(`${base}/agent/phi-foryou`, { method: "PUT", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify({ name: "4u", named: true, cwd: d, busy: true, messages: [{ id: "m", role: "assistant", text: "Hi" }], screen: [{ kind: "foryou", foryou: forYouStrip(d) }] }) });
	const page = await browser.newPage({ viewport: { width: 1180, height: 820 }, hasTouch: true });
	await page.addInitScript(() => { localStorage.phiWs = JSON.stringify({ insp: true }); localStorage.phiRemoteSession = "phi-foryou"; localStorage.phiFyView = "chat"; });
	await page.goto(`${base}/#token=${token}`);
	const rows = page.locator("#inspFy .lv");
	await rows.first().waitFor({ timeout: 12000 });
	await page.waitForTimeout(300);
	assert.equal(await rows.count(), 12);
	for (let i = 0; i < 12; i++) assert.ok(await rows.nth(i).isVisible() || (await rows.nth(i).scrollIntoViewIfNeeded(), await rows.nth(i).isVisible()), `row ${i} visible`);
	assert.equal(await page.locator("#inspFy").getByText(/\+\d+ more/).count(), 0);
});
}

{ // brook 2026-12-08: "the inspector is open by default on wide screens (iPad and monitor). On a first visit, or with no saved choice, it shows. iPhone is unchanged."
for (const [layout, viewport, open] of [["iPad", { width: 1180, height: 820 }, true], ["monitor", { width: 1920, height: 1080 }, true], ["iPhone", { width: 402, height: 874 }, false]]) {
	test(`inspector default (${layout}, fresh storage): ${open ? "open" : "hidden"}`, async t => {
		const d = mkdtempSync(join(tmpdir(), "insp-def-")), token = "i".repeat(32);
		const hub = await startRemoteHub({ token, port: 0, home: d, plugins: [] });
		t.after(() => hub.close());
		await fetch(`http://127.0.0.1:${hub.port}/agent/s1`, { method: "PUT", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify({ name: "s1", named: true, cwd: d, busy: false, messages: [{ id: "m", role: "assistant", text: "Hi" }] }) });
		const page = await browser.newPage({ viewport, hasTouch: layout !== "monitor" });
		await page.addInitScript(() => { localStorage.phiRemoteSession = "s1"; });
		await page.goto(`http://127.0.0.1:${hub.port}/#token=${token}`);
		await page.waitForTimeout(800);
		const shown = await page.evaluate(() => { const a = document.getElementById("inspector"); if (!a || a.hidden) return false; const r = a.getBoundingClientRect(); return r.width > 0 && r.left < innerWidth - 10; });
		assert.equal(shown, open);
	});
}
}
