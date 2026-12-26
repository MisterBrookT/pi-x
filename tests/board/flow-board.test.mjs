// @area board @speed pr
// @passes-on-base 2026-12-27: only sets up its tabs in config/inspector.json; phi #402 refuses a whole tab list over the API
// tools 2026-12-26 (the /v2/ page goes, phi deletes it): the board moves to today's page as the inspector section `canvas`.
// brook 2026-12-12: "perfect-freehand on a plain canvas; Apple Pencil pressure via pointer events, and mouse or finger; pen and
// eraser, 3 colors, undo/redo, clear; pan and zoom ... strokes JSON plus a PNG in ~/.phi/boards ... syncs between devices".
// Rule: off, with no request and no board in the page, until an inspector tab lists it and that tab is open; one drawing per
// session; a drawing that did not load cannot be drawn on, so it is never saved over. iPhone 402, iPad 1180, Mac 1440.
import "../helpers/hermetic.mjs";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { newPage, useBrowser } from "../helpers/browser.mjs";

const dir = realpathSync(mkdtempSync(join(tmpdir(), "bd-")));
process.env.PHI_HOME = dir; process.env.STATE_EVENTS = join(dir, "events");
const { startRemoteHub } = await import("../../plugins/remote/hub/remote-hub.ts");
const { inspectorHub } = await import("../../plugins/remote/hub/inspector-routes.ts");
const { boardHub } = await import("../../plugins/board/hub.ts");
const token = "b".repeat(32), headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
useBrowser();
let hub, base, beat;
const send = id => fetch(`${base}/agent/${id}`, { method: "PUT", headers, body: JSON.stringify({ name: id, named: true, cwd: dir, busy: false, messages: [{ id: "1", role: "user", text: `chat of ${id}` }] }) });
const tabs = list => { mkdirSync(join(dir, "config"), { recursive: true }); writeFileSync(join(dir, "config/inspector.json"), JSON.stringify({ tabs: list })); };
const INFO = { name: "Info", icon: "info", sections: ["info"] }, CANVAS = { name: "Canvas", icon: "doc", sections: ["canvas"] };
const VIEWS = { iphone: { width: 402, height: 874 }, ipad: { width: 1180, height: 820 }, mac: { width: 1440, height: 900 } };
const saved = id => { const f = join(dir, "boards", `session-${id}.json`); return existsSync(f) ? JSON.parse(readFileSync(f, "utf8")).strokes : []; };
const until = async (f, what) => { for (const end = Date.now() + 8000; Date.now() < end; await new Promise(r => setTimeout(r, 50))) if (await f()) return; assert.fail(`timed out: ${what}`); };

test.before(async () => {
	hub = await startRemoteHub({ token, port: 0, transports: [], home: dir, phiHome: dir, plugins: [inspectorHub(), boardHub()] }); base = `http://127.0.0.1:${hub.port}`;
	const all = () => Promise.all(["one", "two", "three", "four", "five", "six", "iphone", "ipad", "mac"].map(send)); await all(); beat = setInterval(() => void all().catch(() => {}), 2000);
});
test.after(async () => { clearInterval(beat); await hub.close(); });

async function open(t, session, view = "ipad") {
	const page = await newPage(t, { viewport: VIEWS[view], hasTouch: view !== "mac" }), errors = [], asked = [];
	page.on("pageerror", e => errors.push(e.message)); page.on("request", r => { if (/\/api\/board/.test(r.url())) asked.push(r.url()); });
	await page.addInitScript(s => { localStorage.phiRemoteSession = s; }, session);
	await page.goto(`${base}/#token=${token}`);
	await page.waitForFunction(s => typeof current !== "undefined" && current?.id === s, session);
	return { page, errors, asked };
}
const show = async page => {
	await page.waitForFunction(() => !!inspTabOf("canvas")); await page.evaluate(() => inspGo({ type: "open", tab: inspTabOf("canvas") }));
	await page.waitForFunction(() => board?.ready);
	await page.waitForTimeout(300); // the inspector slides in
};
/** A Pencil stroke as the iPad sends it: pointerType pen, pressure rising from light to hard. */
const pen = (page, [x0, y0], [x1, y1]) => page.evaluate(({ x0, y0, x1, y1 }) => {
	const cv = document.querySelector("#inspCanvas canvas"), r = cv.getBoundingClientRect(), n = 24;
	const ev = (type, i) => cv.dispatchEvent(new PointerEvent(type, { pointerId: 7, pointerType: "pen", isPrimary: true, bubbles: true, cancelable: true, button: 0, buttons: type === "pointerup" ? 0 : 1,
		clientX: r.left + x0 + (x1 - x0) * i / n, clientY: r.top + y0 + (y1 - y0) * i / n, pressure: type === "pointerup" ? 0 : 0.1 + 0.9 * i / n }));
	ev("pointerdown", 0); for (let i = 1; i <= n; i++) ev("pointermove", i); ev("pointerup", n);
}, { x0, y0, x1, y1 });
const strokes = page => page.evaluate(() => board?.strokes.length ?? -1);
/** Ink width in a column near the light start and near the hard end. */
const ink = (page, x0, x1, y) => page.evaluate(({ x0, x1, y }) => {
	const cv = document.querySelector("#inspCanvas canvas"), k = cv.width / cv.clientWidth, ctx = cv.getContext("2d");
	return [x0, x1].map(x => { const d = ctx.getImageData(Math.round(x * k), Math.round((y - 30) * k), 1, Math.round(60 * k)).data; let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i] < 128) n++; return n / k; });
}, { x0, x1, y });

test("off until a tab lists it, and nothing is asked, mounted or kept while its tab is not open", async t => {
	await tabs([INFO]);
	const { page, errors, asked } = await open(t, "one");
	await page.evaluate(() => inspGo({ type: "open", tab: "info" }));
	assert.equal(await page.locator("#inspCanvas").isVisible(), false); assert.equal(await page.evaluate(() => board), null);
	await tabs([INFO, CANVAS]); await page.reload(); await page.waitForFunction(() => !!inspTabOf("canvas"));
	assert.equal(await page.locator("#inspCanvas canvas").count(), 0); assert.deepEqual(asked, []);
	await show(page); await pen(page, [40, 200], [200, 200]); assert.equal(await strokes(page), 1);
	await page.evaluate(() => inspGo({ type: "tab", tab: "info" }));
	assert.equal(await page.evaluate(() => board), null); assert.equal(await page.locator("#inspCanvas canvas").count(), 0);
	await until(() => existsSync(join(dir, "boards/session-one.png")), "closing saves the picture");
	assert.deepEqual(errors, []);
});

for (const view of Object.keys(VIEWS)) test(`${view}: Pencil pressure, mouse, undo, redo; a reload brings the drawing back; its path goes into the message`, async t => {
	await tabs([INFO, CANVAS]);
	const { page, errors } = await open(t, view, view); await show(page);
	const box = await page.locator("#inspCanvas canvas").boundingBox();
	assert.ok(box.width >= Math.min(380, VIEWS[view].width - 40) && box.height > 500, `it fills the inspector: ${box.width}x${box.height}`);
	const bar = await page.locator(".board-bar").boundingBox(); assert.ok(bar.x >= box.x && bar.x + bar.width <= box.x + box.width + 1, "the tool bar fits");
	await pen(page, [40, 200], [300, 200]);
	const [light, hard] = await ink(page, 60, 280, 200); assert.ok(hard > light * 1.6, `the hard end is wider: ${light}, ${hard}`);
	await page.locator('[data-color="1"]').click();
	await page.mouse.move(box.x + 60, box.y + 320); await page.mouse.down(); await page.mouse.move(box.x + 160, box.y + 340, { steps: 8 }); await page.mouse.up();
	assert.equal(await strokes(page), 2);
	await page.locator('[data-act="undo"]').click(); assert.equal(await strokes(page), 1);
	await page.locator('[data-act="redo"]').click(); assert.equal(await strokes(page), 2);
	await until(() => saved(view).length === 2 && existsSync(join(dir, `boards/session-${view}.png`)), "saved");
	assert.equal(saved(view)[1].color, "#e5484d");
	if (process.env.BOARD_SHOTS) await page.screenshot({ path: join(process.env.BOARD_SHOTS, `canvas-${VIEWS[view].width}.png`) });
	await page.locator('[data-act="send"]').click();
	await page.waitForFunction(p => document.getElementById("input").value.includes(p), join(dir, `boards/session-${view}.png`));
	await page.reload(); await page.waitForFunction(() => typeof current !== "undefined" && !!current); await show(page); assert.equal(await strokes(page), 2);
	assert.deepEqual(errors, []);
});

test("another device sees a stroke at once; each session has its own drawing", async t => {
	await tabs([INFO, CANVAS]);
	const a = await open(t, "two"), b = await open(t, "two", "mac"); await show(a.page); await show(b.page);
	await pen(a.page, [50, 200], [200, 220]); await b.page.waitForFunction(() => board.strokes.length === 1);
	await a.page.evaluate(() => window.open === undefined || (active = "three", renderList(), wsPaint()));
	await a.page.waitForFunction(() => board?.ready && board.name === "session-three"); assert.equal(await strokes(a.page), 0);
	assert.deepEqual([...a.errors, ...b.errors], []);
});

const away = page => page.evaluate(() => { events.close(); }), back = page => page.evaluate(() => { connect(); });
const drawn = async (session, n, what) => { await until(() => saved(session).length === n, what); await new Promise(r => setTimeout(r, 1200)); assert.equal(saved(session).length, n, `${what}, also after the next save`); };

test("a page that was away reads the board before it saves: both devices' strokes stay, also after undo", async t => {
	await tabs([INFO, CANVAS]);
	const a = await open(t, "five"), b = await open(t, "five", "mac"); await show(a.page); await show(b.page);
	await away(a.page); await pen(b.page, [50, 100], [200, 100]); await until(() => saved("five").length === 1, "B's stroke"); assert.equal(await strokes(a.page), 0, "A missed it");
	await back(a.page); await pen(a.page, [50, 300], [200, 300]); // at once: the read may still be on its way
	await drawn("five", 2, "both strokes"); await a.page.waitForFunction(() => board.strokes.length === 2); await b.page.waitForFunction(() => board.strokes.length === 2);
	await a.page.locator('[data-act="undo"]').click(); await drawn("five", 1, "undo takes only A's own"); assert.equal(await b.page.evaluate(() => board.strokes[0].pts[0][1] < 200), true);
	// The other way back: the page was only hidden, its stream silent.
	await away(a.page); await pen(b.page, [50, 150], [200, 150]); await until(() => saved("five").length === 2, "B's second");
	await a.page.evaluate(() => document.dispatchEvent(new Event("visibilitychange"))); await a.page.waitForFunction(() => board.strokes.length === 2);
	assert.deepEqual([...a.errors, ...b.errors], []);
});

test("a stroke drawn without a network is sent once it is back, next to what the other device drew", async t => {
	await tabs([INFO, CANVAS]);
	const a = await open(t, "six"), b = await open(t, "six", "mac"); await show(a.page); await show(b.page);
	await away(a.page); await a.page.route("**/api/board/**", r => r.abort()); await pen(a.page, [50, 300], [200, 300]);
	await a.page.locator(".board-note", { hasText: "Not saved" }).waitFor(); await pen(b.page, [50, 100], [200, 100]); await until(() => saved("six").length === 1, "B's stroke");
	await a.page.unroute("**/api/board/**"); await back(a.page); await drawn("six", 2, "both strokes"); await a.page.locator(".board-note").waitFor({ state: "hidden" });
	assert.equal(await strokes(a.page), 2);
});

test("a drawing that did not load cannot be drawn on or saved over; a tap loads it", async t => {
	await tabs([INFO, CANVAS]);
	const old = [{ id: "s1", color: "#1d1d1f", size: 6, pen: false, pts: [[10, 10, 0.5], [90, 90, 0.5]] }];
	const { page } = await open(t, "four"); let fail = true;
	writeFileSync(join(dir, "boards/session-four.json"), JSON.stringify({ name: "session-four", strokes: [...old, { ...old[0], id: "early" }] }));
	await page.route("**/api/board/session-four", r => fail ? r.fulfill({ status: 500, json: { error: "disk" } }) : r.continue());
	await page.waitForFunction(() => !!inspTabOf("canvas")); await page.evaluate(() => inspGo({ type: "open", tab: inspTabOf("canvas") }));
	await page.locator(".board-note", { hasText: "did not load" }).waitFor();
	await pen(page, [40, 200], [200, 200]); assert.equal(await strokes(page), 0);
	await page.evaluate(s => events.dispatchEvent(new MessageEvent("board", { data: JSON.stringify({ name: "session-four", add: s }) })), { ...old[0], id: "early" }); assert.equal(await strokes(page), 1, "a live stroke came before the load");
	for (const act of ["undo", "redo", "clear", "send"]) await page.locator(`[data-act="${act}"]`).click();
	assert.equal(await strokes(page), 1, "no button works yet"); assert.equal(await page.inputValue("#input"), ""); await page.waitForTimeout(1000); assert.equal(saved("four").length, 2);
	fail = false; await page.locator(".board-note").click(); await page.waitForFunction(() => board.ready); assert.deepEqual(await page.evaluate(() => board.strokes.map(s => s.id).sort()), ["early", "s1"]);
	await page.keyboard.press("Meta+z"); assert.equal(await strokes(page), 2, "nothing of this visit to undo");
});

test("the vendored perfect-freehand is the npm 1.2.3 copy", () => {
	const npm = readFileSync(new URL("../../node_modules/perfect-freehand/dist/esm/index.mjs", import.meta.url), "utf8").replace(/\n\/\/# sourceMappingURL.*$/, "").replace(/export\{[^}]*\};?\s*$/, "");
	assert.ok(readFileSync(new URL("../../plugins/board/web/freehand.ts", import.meta.url), "utf8").includes(npm));
});
