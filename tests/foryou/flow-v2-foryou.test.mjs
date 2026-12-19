// @area 4u @speed pr
// brook 2026-12-19 (phi v2 audit; he moves to the New page next and 4u is in his daily flow): "on the New page /v2/ the
// inspector has only Info, Board, Git, Files. There's no 4u or Feed view, and no 4u card in the sidebar or Inbox rows."
// Rule: at iPhone 402, iPad 1180 and monitor 1920 the new page's inspector lists 4u and Feed; 4u draws the open items
// (strip rows with the short source label first, then the posts), Feed draws the filter log; the sidebar card reads
// '4u N, K need you' and opens 4u; the Inbox lists the 4u rows that need brook. Shots: ~/.phi/shots/v2-4u/.
import "../helpers/hermetic.mjs";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { newPage, useBrowser } from "../helpers/browser.mjs";

const dir = mkdtempSync(join(tmpdir(), "phi-v2-4u-"));
process.env.PHI_HOME = dir;
process.env.STATE_EVENTS = join(dir, "events");
const db = await import("../../plugins/foryou/db.ts");
const { startRemoteHub } = await import("../../plugins/remote/hub/remote-hub.ts");
const { forYouHub } = await import("../../plugins/foryou/hub.ts");
const { groupsHub } = await import("../../plugins/remote/hub/groups.ts");

const fy = join(dir, "fy"); mkdirSync(join(fy, "memory"), { recursive: true });
db.insertItem({ title: "reply to the reimbursement", source: "WeChat: 某大 许晴 报销", sourceKey: "wechat:meijia", urgency: 1 }, fy, { kind: "direct-prompt" });
db.insertItem({ title: "Review due Fri", source: "Gmail", sourceKey: "gmail:inbox" }, fy, { kind: "direct-prompt" });
const r = db.startRound(fy);
db.saveMessages([{ id: "1", source: "Feishu: Group G", sourceKey: "feishu:oc_1", time: "", sender: "B", text: "can you review?", verdict: "drop" }], r, fy);
db.endRound(r, { sources_read: 1, msgs_read: 1, passed: 0, dropped: 1, items_open: 2, added: 0, merged: 0, closed: 0, errors: [], model: "", model_ms: 0, prompt_chars: 0 }, fy);

const token = "f".repeat(32), browser = useBrowser(), shots = join(userInfo().homedir, ".phi/shots/v2-4u");
mkdirSync(shots, { recursive: true });
let hub, base;
test.before(async () => {
	hub = await startRemoteHub({ token, port: 0, transports: [], termSocket: join(dir, "term.sock"), plugins: [forYouHub({ dir: fy, start: async () => {} }), groupsHub({ runsDir: join(dir, "runs"), tickMs: 100 })] });
	base = `http://127.0.0.1:${hub.port}`;
});
test.after(async () => { await fetch(`${base}/api/term/quit`, { method: "POST", headers: { authorization: `Bearer ${token}` } }).catch(() => {}); await hub.close(); });

for (const [device, viewport] of [["iphone", { width: 402, height: 874 }], ["ipad", { width: 1180, height: 820 }], ["monitor", { width: 1920, height: 1080 }]]) {
	test(`${device}: /v2/ inspector has 4u and Feed; sidebar card and Inbox rows show 4u`, async t => {
		const page = await newPage(t, { viewport, hasTouch: true }), errors = [];
		page.on("pageerror", e => errors.push(e.message));
		await page.goto(`${base}/v2/#token=${token}`);
		await page.waitForFunction(() => document.body.dataset.ready === "1", null, { timeout: 20000 });
		const phone = viewport.width <= 700, shot = n => (device !== "ipad" ? page.screenshot({ path: join(shots, `${n}-${viewport.width}.png`) }) : null);
		// Sidebar card: the one summary line.
		if (phone) await page.evaluate(() => document.body.classList.add("show-side"));
		await page.locator("#fySide").waitFor({ timeout: 10000 });
		assert.equal((await page.locator("#fySide").textContent()).trim(), "4u 2, 1 need you");
		// Inbox: the 4u row that needs brook, short source label first.
		await page.evaluate(() => keyRun.inbox());
		const row = page.locator("#inbox .inbox-row", { hasText: "reply to the reimbursement" });
		await row.first().waitFor({ timeout: 5000 });
		assert.match(await row.first().textContent(), /WeChat: 某大 许晴 报销: reply to the reimbursement/);
		await shot("side-inbox");
		await page.evaluate(() => keyRun.inbox());
		// Inspector: 4u and Feed are listed; the card opens 4u.
		await page.locator("#fySide").click();
		const names = await page.evaluate(() => allViews().map(v => v.name));
		assert.ok(names.includes("4u") && names.includes("Feed"), names.join(","));
		await page.locator('#dbody[data-view="4u"] .tl-post').first().waitFor({ timeout: 8000 });
		const body = await page.locator("#dbody").textContent();
		assert.match(body, /reply to the reimbursement/); assert.match(body, /Review due Fri/);
		assert.deepEqual((await page.locator("#dbody .fy-v2-strip .sr-from").allTextContents()).sort(), ["Gmail", "WeChat: 某大 许晴 报销"]);
		await shot("inspector-4u");
		await page.evaluate(() => fyShow("feed"));
		await page.locator('#dbody[data-view="feed"] .lg-row').first().waitFor({ timeout: 8000 });
		assert.match(await page.locator("#dbody").textContent(), /Feishu: Group G/);
		await shot("inspector-feed");
		assert.deepEqual(errors, []);
	});
}
