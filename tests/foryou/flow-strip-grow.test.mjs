// @area 4u @speed slow
// brook 11-02 (iPad, 4u chat): with the card strip showing, a several-line draft hid the end of the last reply.
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import { startRemoteHub } from "../../plugins/remote/hub/remote-hub.ts";
import { forYouHub } from "../../plugins/foryou/hub.ts";
import { addItem } from "../../plugins/foryou/items.ts";

const lastBottom = () => { const w = document.createTreeWalker(document.getElementById("messages"), 4); let n; while ((n = w.nextNode())) if (n.data.includes("LASTLINE")) { const r = document.createRange(); r.selectNodeContents(n); return r.getBoundingClientRect().bottom; } return -1; };
const stackTop = () => Math.min(...["#liveStrip", "#phoneWaits", "#input", "#form"].map(s => document.querySelector(s)).filter(e => e && e.closest("#form") /* brook 11-26: the strip may sit in the inspector */ && e.getBoundingClientRect().height > 0).map(e => e.getBoundingClientRect().top));

for (const [layout, viewport] of [["iPad", { width: 1180, height: 820 }], ["iPad 820", { width: 820, height: 1180 }]]) {
  test(`4u chat (${layout}): with the card strip, a 4-line draft keeps the last line of the last reply visible`, async t => {
    const d = mkdtempSync(join(tmpdir(), "fy-grow-")), token = "grow-token-1234567890abcdef";
    addItem({ text: "WISE: missed Day 1 talk, email organizers", source: "Feishu: WISE" }, d);
    const hub = await startRemoteHub({ token, port: 0, home: d, plugins: [forYouHub({ dir: d, start: async () => {} })] });
    const browser = await chromium.launch();
    t.after(async () => { await browser.close(); await hub.close(); });
    const messages = Array.from({ length: 30 }, (_, i) => ({ id: "m" + i, role: i % 2 ? "assistant" : "user", text: `msg ${i} ` + "word ".repeat(60) }));
    messages.push({ id: "last", role: "assistant", text: "Summary:\n\n- one\n- two\n- LASTLINE" });
    await fetch(`http://127.0.0.1:${hub.port}/agent/pix-foryou`, { method: "PUT", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify({ name: "4u", named: true, cwd: d, busy: false, messages, footer: { waits: "news-running: Kestrel docs" } }) });
    const page = await browser.newPage({ viewport, hasTouch: true });
    await page.addInitScript(() => { localStorage.pixWs = JSON.stringify({ insp: true }); /* brook 11-26: these rows live in the inspector now */ localStorage.pixRemoteSession = "pix-foryou"; localStorage.pixFyView = "chat"; });
    await page.goto(`http://127.0.0.1:${hub.port}/#token=${token}`);
    await page.locator("#liveStrip [data-strip-card]").waitFor({ timeout: 12000 });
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
