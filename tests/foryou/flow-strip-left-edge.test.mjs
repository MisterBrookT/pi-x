// @area 4u @speed pr @mac
// brook 2026-12-11: moved from the phi base (tests/remote/hub/flow-strip-left-edge.test.mjs): the 4u strip renders only with
// the 4u plugin, which lives here.
// @mac: ±0.5 px glyph alignment depends on the macOS fonts
// brook 11-09 20:05 (live iPad shot): "4u 19 ^ and 3/7 todo: their left characters are not aligned." The todo text started at
// x≈411, "4u 19" at x≈422 (the fold button's own padding). The first glyph of the status row, the todo row and the 4u count row
// share one left x (±0.5 px), measured on the first visible text node, not the box.
// brook 11-26: the status, todo and 4u rows moved to the inspector; above the input only the counts line stays. The todo and
// 4u rows still share one left x in the inspector; the counts line has no empty row or band under it.
// brook 11-09 20:05: "There's an empty divider row under 4u 19 with no content: drop it." No visible row above the input is empty.
import test from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { openInspector } from "../helpers/inspector.mjs";
import { startRemoteHub } from "../../plugins/remote/hub/remote-hub.ts";
import { screenRows, statusPart, todoPart } from "../../plugins/core/screen-state.ts";

const todos = [{ id: "1", text: "Phi deploy relay", status: "active" }, ...[2, 3, 4].map(i => ({ id: String(i), text: "step " + i, status: "pending" }))];
const rows = Array.from({ length: 19 }, (_, i) => ({ id: "c" + i, kind: "card", text: "Card " + i }));
for (const [layout, viewport] of [["iPad", { width: 1180, height: 820 }], ["iPhone", { width: 390, height: 844 }]]) {
	test(`strip left edge (${layout} ${viewport.width}): one glyph column, no empty row`, async t => {
		const token = "e".repeat(32), hub = await startRemoteHub({ token, port: 0 }), browser = await chromium.launch();
		t.after(async () => { await browser.close(); await hub.close(); });
		const base = `http://127.0.0.1:${hub.port}`;
		const status = "3 background jobs running";
		const screen = [...screenRows({ todo: todoPart(todos), status: statusPart(status, false) }), { kind: "foryou", foryou: { count: rows.length, folded: true, rows } }];
		await fetch(`${base}/agent/phi-foryou`, { method: "PUT", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify({ name: "4u", named: true, cwd: "/tmp", busy: false, messages: [{ id: "m", role: "user", text: "edge fixture" }], screen, footer: { status } }) });
		const page = await (await browser.newContext({ viewport, hasTouch: true })).newPage();
		await page.addInitScript(() => { localStorage.phiWs = JSON.stringify({ insp: true }); /* brook 11-26: these rows live in the inspector now */ localStorage.phiRemoteSession = "phi-foryou"; localStorage.phiFyChat = "1"; localStorage.phiFyView = "chat"; });
		await page.goto(`${base}/#token=${token}`); await page.getByText("edge fixture").waitFor();
		await openInspector(page); // under 1000 px a fresh page starts with it closed, whatever phiWs says (phi #144)
		await page.locator("#liveStrip .lv-fold").waitFor(); await page.waitForFunction(() => document.querySelector("#inspJobNote")?.textContent);
		// brook 2026-12-09 (nightly red under load): the inspector shows the Todo section one animation frame after it fills
		// (inspSections via requestAnimationFrame); a loaded Mac runs that frame late, so wait for it before measuring.
		await page.locator("#todoBar summary").waitFor({ state: "visible" });
		const r = await page.evaluate(() => {
			const glyph = el => { const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); for (let n; (n = w.nextNode());) { if (!n.textContent.trim()) continue; const p = n.parentElement; const cs = getComputedStyle(p); if (cs.visibility === "hidden" || !p.getClientRects().length) continue; const g = document.createRange(); const i = n.textContent.search(/\S/); g.setStart(n, i); g.setEnd(n, i + 1); return { x: g.getBoundingClientRect().left, t: n.textContent.trim().slice(0, 12) }; } return null; };
			const form = document.getElementById("form"), box = form.querySelector(".box");
			const empty = [];
			const walk = e => { for (const c of e.children) { if (c === box || box.contains(c) || c.id === "piFooter" || c.matches("svg,svg *,img") || c.closest("details:not([open]) > :not(summary)")) continue; const b = c.getBoundingClientRect(); if (b.height > 0 && b.width > 0 && b.bottom <= box.getBoundingClientRect().top + 0.5 && !(c.innerText ?? c.textContent).trim() && !c.querySelector("svg,img,textarea,input")) empty.push(c.tagName + "#" + c.id + "." + c.className + " h" + b.height); else walk(c); } };
			walk(form);
			// Two hairlines with nothing between them read as an empty row: the strip's bottom rule and the box's top rule.
			const s = document.getElementById("liveStrip").getBoundingClientRect(), bt = box.getBoundingClientRect().top;
			const stripRule = parseFloat(getComputedStyle(document.getElementById("liveStrip")).borderBottomWidth), boxRule = parseFloat(getComputedStyle(box).borderTopWidth) || parseFloat(getComputedStyle(box, "::before").height) || 0;
			return { status: glyph(document.getElementById("inspJobNote")), todo: glyph(document.querySelector("#todoBar summary")), fy: glyph(document.querySelector("#liveStrip .lv-h")), empty, gap: bt - s.bottom, stripRule };
		});
		assert.ok(r.status && r.todo && r.fy, JSON.stringify(r));
		assert.ok(Math.abs(r.todo.x - r.fy.x) <= 0.5, `todo "${r.todo.t}" at ${r.todo.x}, 4u "${r.fy.t}" at ${r.fy.x}`);
		assert.deepEqual(r.empty, [], "no empty row above the input");
		await page.screenshot({ path: `.shots/fix-${viewport.width}.png` });
	});
}
