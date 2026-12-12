// @area board @speed pr
// brook 2026-12-12: "the whiteboard tab kind, as a plugin ... perfect-freehand on a plain canvas; Apple Pencil pressure via
// pointer events, and mouse or finger; pen and eraser, 3 colors, undo/redo, clear; pan and zoom ... Saved as strokes JSON
// plus a PNG in ~/.phi/boards/<name>.json/.png ... autosaved. The open board syncs between devices ... 'Send to terminal'
// types the PNG's path into the most recent terminal tab. New board from the + menu."
// Rule: each case runs at iPhone 402, iPad 1180 and monitor 1920, on a hermetic hub (its own PHI_HOME, pty host).
import "../helpers/hermetic.mjs";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { newPage, useBrowser } from "../helpers/browser.mjs";

const dir = mkdtempSync(join(tmpdir(), "phi-board-"));
process.env.PHI_HOME = dir;
process.env.STATE_EVENTS = join(dir, "events");
const { startRemoteHub } = await import("../../plugins/remote/hub/remote-hub.ts");
const { boardHub } = await import("../../plugins/board/hub.ts");

const token = "b".repeat(32), browser = useBrowser();
let hub, base;
test.before(async () => { hub = await startRemoteHub({ token, port: 0, transports: [], termSocket: join(dir, "term.sock"), plugins: [boardHub()] }); base = `http://127.0.0.1:${hub.port}`; });
test.after(async () => { await fetch(`${base}/api/term/quit`, { method: "POST", headers: { authorization: `Bearer ${token}` } }).catch(() => {}); await hub.close(); });

async function open(t, viewport, q = "") {
	const page = await newPage(t, { viewport, hasTouch: true }), errors = [];
	page.on("pageerror", e => errors.push(e.message));
	await page.goto(`${base}/v2/${q}#token=${token}`);
	await page.waitForFunction(() => document.body.dataset.ready === "1", null, { timeout: 20000 });
	return { page, errors };
}
// Boards from earlier cases are open too (every saved board mounts at boot): wait for the new one to be the active tab.
const newBoard = async page => {
	const before = await page.evaluate(() => [...window.__tabs.keys()]);
	await page.evaluate(() => { document.body.classList.add("show-side"); document.getElementById("side-new").click(); });
	await page.locator('.menu button[data-item="New Board"]').click();
	const id = await (await page.waitForFunction(b => [...window.__tabs.values()].find(x => x.kind === "board" && !b.includes(x.id) && x.el.classList.contains("on"))?.id, before)).jsonValue();
	await page.evaluate(() => document.body.classList.remove("show-side"));
	return id.slice("board-".length);
};
// A pen stroke as the iPad's Pencil sends it: pointerType pen, pressure rising from light to hard.
const penStroke = (page, name, [x0, y0], [x1, y1], pressure = [0.1, 1]) => page.evaluate(({ name, x0, y0, x1, y1, pressure }) => {
	const cv = document.querySelector(".term.on .board canvas"), r = cv.getBoundingClientRect(), n = 24;
	const ev = (type, i) => cv.dispatchEvent(new PointerEvent(type, { pointerId: 7, pointerType: "pen", isPrimary: true, bubbles: true, cancelable: true, button: 0, buttons: type === "pointerup" ? 0 : 1,
		clientX: r.left + x0 + (x1 - x0) * i / n, clientY: r.top + y0 + (y1 - y0) * i / n, pressure: type === "pointerup" ? 0 : pressure[0] + (pressure[1] - pressure[0]) * i / n }));
	ev("pointerdown", 0); for (let i = 1; i <= n; i++) ev("pointermove", i); ev("pointerup", n);
	return window.__boards.get(name).strokes.length;
}, { name, x0, y0, x1, y1, pressure });
const strokes = (page, name) => page.evaluate(n => window.__boards.get(n)?.strokes.length ?? -1, name);
// Ink width across the stroke: the drawn pixels in a column near the light start and near the hard end.
const inkWidths = (page, x0, x1, y) => page.evaluate(({ x0, x1, y }) => {
	const cv = document.querySelector(".term.on .board canvas"), k = cv.width / cv.clientWidth, ctx = cv.getContext("2d");
	const col = x => { const d = ctx.getImageData(Math.round(x * k), Math.round((y - 30) * k), 1, Math.round(60 * k)).data; let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i] < 128) n++; return n / k; };
	return [col(x0), col(x1)];
}, { x0, x1, y });

for (const [device, viewport] of [["iphone", { width: 402, height: 874 }], ["ipad", { width: 1180, height: 820 }], ["monitor", { width: 1920, height: 1080 }]]) {
	test(`${device}: + > New Board; a Pencil stroke's width follows its pressure; undo and redo`, async t => {
		const { page, errors } = await open(t, viewport);
		const name = await newBoard(page);
		await page.evaluate(() => document.body.classList.remove("show-side"));
		assert.equal(await penStroke(page, name, [40, 200], [300, 200]), 1);
		const [light, hard] = await inkWidths(page, 60, 280, 200);
		assert.ok(hard > light * 1.6, `the hard end is wider: light ${light}, hard ${hard}`);
		await page.locator('.term.on [data-act="undo"]').click();
		assert.equal(await strokes(page, name), 0);
		await page.locator('.term.on [data-act="redo"]').click();
		assert.equal(await strokes(page, name), 1);
		assert.deepEqual(errors, []);
	});

	test(`${device}: save and reload keeps the strokes; the board is JSON plus a PNG in boards/`, async t => {
		const { page, errors } = await open(t, viewport);
		const name = await newBoard(page);
		await page.evaluate(() => document.body.classList.remove("show-side"));
		await penStroke(page, name, [40, 150], [250, 260]);
		await page.locator('.term.on [data-color="1"]').click();
		await penStroke(page, name, [40, 300], [250, 300]);
		await page.evaluate(n => window.__boards.get(n).save(), name);
		const json = JSON.parse(readFileSync(join(dir, "boards", name + ".json"), "utf8"));
		assert.equal(json.strokes.length, 2);
		assert.equal(json.strokes[1].color, "#e5484d");
		assert.ok(readFileSync(join(dir, "boards", name + ".png")).subarray(1, 4).toString() === "PNG");
		await page.reload();
		await page.waitForFunction(() => document.body.dataset.ready === "1", null, { timeout: 20000 });
		await page.waitForFunction(n => window.__boards.get(n)?.strokes.length === 2, name);
		assert.deepEqual(errors, []);
	});

	test(`${device}: a second page sees the stroke live`, async t => {
		const a = await open(t, viewport);
		const name = await newBoard(a.page);
		await a.page.evaluate(() => document.body.classList.remove("show-side"));
		const b = await open(t, viewport, `?tab=board-${name}`);
		await b.page.waitForFunction(n => window.__boards.has(n), name);
		await b.page.waitForTimeout(300);
		await penStroke(a.page, name, [50, 200], [200, 220]);
		await b.page.waitForFunction(n => window.__boards.get(n).strokes.length === 1, name, { timeout: 5000 });
		assert.deepEqual([...a.errors, ...b.errors], []);
	});

	test(`${device}: Send types the PNG's path into the most recent terminal tab`, async t => {
		const { page, errors } = await open(t, viewport);
		await page.evaluate(() => window.__newTab({ cwd: "/tmp" }));
		await page.waitForTimeout(500);
		const term = await page.evaluate(() => [...window.__tabs.values()].find(x => x.el.classList.contains("on")).id);
		await page.keyboard.type("cat > /dev/null # ");
		const name = await newBoard(page);
		await page.evaluate(() => document.body.classList.remove("show-side"));
		await penStroke(page, name, [40, 200], [200, 200]);
		await page.locator('.term.on [data-act="send"]').click();
		await page.waitForFunction(id => window.__tabs.get(id).el.classList.contains("on"), term);
		const png = join(dir, "boards", name + ".png");
		assert.ok(existsSync(png));
		const text = () => page.evaluate(id => { const b = window.__tabs.get(id).t.buffer.active, out = []; for (let y = 0; y < b.length; y++) out.push(b.getLine(y)?.translateToString(true) ?? ""); return out.join(""); }, term);
		for (const end = Date.now() + 8000; Date.now() < end && !(await text()).includes(name + ".png"); ) await page.waitForTimeout(100);
		assert.ok((await text()).replace(/\s/g, "").includes(png), `the path ${png} is typed in`);
		assert.deepEqual(errors, []);
	});
}

test("the vendored perfect-freehand is the npm 1.2.3 copy", () => {
	const npm = readFileSync(new URL("../../node_modules/perfect-freehand/dist/esm/index.mjs", import.meta.url), "utf8").replace(/\n\/\/# sourceMappingURL.*$/, "").replace(/export\{[^}]*\};?\s*$/, "");
	assert.ok(readFileSync(new URL("../../plugins/board/web/freehand.ts", import.meta.url), "utf8").includes(npm));
});

test("ipad: a drawing for brook (screenshot)", async t => {
	const { page } = await open(t, { width: 1180, height: 820 });
	const name = await newBoard(page);
	await page.evaluate(() => document.body.classList.remove("show-side"));
	// A small sketch: a box, a circle, an arrow between them (Pencil pressure swelling mid-stroke), a red underline.
	const path = (pts, color) => page.evaluate(({ pts, color }) => {
		document.querySelector(`.term.on [data-color="${color}"]`).click();
		const cv = document.querySelector(".term.on .board canvas"), r = cv.getBoundingClientRect();
		pts.forEach(([x, y, p], i) => cv.dispatchEvent(new PointerEvent(i === 0 ? "pointerdown" : i === pts.length - 1 ? "pointerup" : "pointermove", { pointerId: 3, pointerType: "pen", bubbles: true, cancelable: true, buttons: 1, clientX: r.left + x, clientY: r.top + y, pressure: p })));
	}, { pts, color });
	const line = (a, b, n = 30) => Array.from({ length: n + 1 }, (_, i) => [a[0] + (b[0] - a[0]) * i / n, a[1] + (b[1] - a[1]) * i / n, 0.25 + 0.7 * Math.sin(Math.PI * i / n)]);
	await path([...line([120, 180], [330, 175]), ...line([330, 175], [335, 330]), ...line([335, 330], [118, 335]), ...line([118, 335], [120, 182])], 0);
	await path(Array.from({ length: 90 }, (_, i) => [620 + 95 * Math.cos(i / 14), 255 + 85 * Math.sin(i / 14), 0.3 + 0.6 * Math.abs(Math.sin(i / 20))]), 2);
	await path(line([360, 255], [510, 255]), 0);
	await path([...line([485, 232], [512, 255], 10), ...line([512, 255], [485, 280], 10)], 0);
	await path(line([140, 400], [700, 410], 60), 1);
	await page.screenshot({ path: process.env.BOARD_SHOT || join(dir, "board-1180.png") });
});
