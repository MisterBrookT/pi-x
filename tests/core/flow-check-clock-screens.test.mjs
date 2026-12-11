// @area ui-phone @speed pr
// @passes-on-base brook 12-03 strip wording update (waits drop the quoted message, Mac row = phone strip); the failing-first check is tests/core/flow-mac-phone-strip.test.mjs
// brook 11-11 (via 4u): "one shared check" for all waits. "The status row shows one line, e.g. 'Waiting on 3 agents,
// phi · check 21:44'." Fixture: 1 chat wait, 1 subagent, 1 bg job. The Mac row and the phone (iPhone 402, iPad 1180)
// show the same single line with one check time.
import test from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
process.env.PHI_HOME = mkdtempSync(join(tmpdir(), "phi-clock-scr-"));
const { createJiti } = await import("jiti");
const jiti = createJiti(import.meta.url);
const W = await jiti.import("../../plugins/chat/waiting.ts");
const C = await jiti.import("../../plugins/shared/check-clock.ts");
const { statusText } = await jiti.import("../../plugins/background/index.ts");
const { statusRowText } = await jiti.import("../../plugins/footer/status-text.ts");
const { screenRows, statusPart } = await jiti.import("../../plugins/core/screen-state.ts");
const { startRemoteHub } = await jiti.import("../../plugins/remote/hub/remote-hub.ts");
const at = (h, m) => new Date(2026, 10, 11, h, m).getTime();
const w = { waits: [{ to: "phi", at: at(21, 28), live: true, what: "spinner fix", check: { n: 0, next: at(21, 58) } }], notices: [] };
const row = statusRowText(new Map([["phi-chat-waits", W.waitingLines(w)], ["phi-background", statusText(1, 1, at(21, 44))], [C.CHECK_STATUS, C.checkStatus(at(21, 44))]]));
const ONE = "Waiting on phi, 1 background job + 1 agent running, check 21:44";

test("Mac TUI status row: one line, one check time (the earliest)", () => assert.equal(row, ONE));

for (const [layout, viewport] of [["iPhone", { width: 402, height: 874 }], ["iPad", { width: 1180, height: 820 }]]) {
	test(`phone status line (${layout}) is the Mac's single line`, async t => {
		const token = "k".repeat(32), hub = await startRemoteHub({ token, port: 0 }), browser = await chromium.launch();
		t.after(async () => { await browser.close(); await hub.close(); });
		const base = `http://127.0.0.1:${hub.port}`;
		await fetch(`${base}/agent/s1`, { method: "PUT", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify({ name: "work", named: true, cwd: "/tmp", busy: false, messages: [{ id: "m", role: "user", text: "go" }], screen: screenRows({ status: statusPart(row, false) }), footer: { status: row } }) });
		const page = await browser.newPage({ viewport, hasTouch: true });
		await page.addInitScript(() => { localStorage.phiRemoteSession = "s1"; });
		await page.goto(`${base}/#token=${token}`);
		// brook 12-03: the wait and the check ride the one strip, as plain parts; the spinner says neither.
		await page.waitForFunction(s => (document.querySelector("#wsStrip")?.textContent || "").includes(s), "check 21:44");
		const parts = await page.$$eval("#wsStrip button", b => b.map(x => x.textContent));
		assert.ok(parts.includes("waiting on phi") && parts.includes("check 21:44"), JSON.stringify(parts));
		assert.equal((parts.join(" ").match(/\d\d:\d\d/g) || []).length, 1, "one check time");
		assert.doesNotMatch(await page.locator("#thinking").textContent(), /Waiting|check/);
	});
}
