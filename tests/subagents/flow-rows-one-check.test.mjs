// @area ui-phone @speed pr
// brook 11-17, on an iPad screenshot ("4 agents running, check 16:17" over rows each ending "check 16:17"/"check 16:20"):
// "Also find another unconsistency. You see? Each worker have their checking time. While in mac side.. All check
// happened in once? Also for style, the spinner not the same dude. Fix these shit all".
// One shared check wakes the parent at the earliest time, so the check time is in the header only; the helper rows on
// the Mac and on the phone (iPhone 402, iPad 1180, monitor 1920) show the same text, no "check", and the same leading
// glyph; a running row spins with the Mac TUI braille frames at the Mac cadence.
import { openInspector } from "../helpers/inspector.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
process.env.PHI_HOME = mkdtempSync(join(tmpdir(), "phi-sa-check-"));
const { createJiti } = await import("jiti");
const jiti = createJiti(import.meta.url);
const { phoneRows, widgetLines } = await jiti.import("../../plugins/subagents/subagent-widget.ts");
const { publishSubagentChecks } = await jiti.import("../../plugins/core/subagent-line.ts");
const { SUBAGENT_SPINNER_FRAMES, SUBAGENT_SPINNER_INTERVAL_MS } = await jiti.import("../../plugins/shared/subagent-spinner.ts");
const { screenRows } = await jiti.import("../../plugins/core/screen-state.ts");
const { startRemoteHub } = await jiti.import("../../plugins/remote/hub/remote-hub.ts");

const now = Date.now(), t = n => now + n * 60000;
publishSubagentChecks([{ role: "subagent", id: "a1" }, { role: "subagent", id: "a2" }], t(5));
const jobs = [
	{ asyncId: "a1", status: "running", mode: "single", startedAt: now - 65000, steps: [{ agent: "worker", label: "fix spinner", status: "running", model: "anthropic/claude-opus-4-5" }] },
	{ asyncId: "a2", status: "running", mode: "single", startedAt: now - 5000, steps: [{ agent: "scout", label: "read rows", status: "running" }] },
	{ asyncId: "a3", status: "failed", mode: "single", startedAt: now - 9000, updatedAt: now - 1000, steps: [{ agent: "reviewer", label: "review", status: "failed" }] },
];
const rows = phoneRows(jobs);
const plain = { fg: (_c, s) => s, bold: s => s };
const mac = widgetLines(jobs, plain, 200, now);

test("Mac helper rows never carry a per-row check time", () => {
	assert.ok(rows[0].nextCheckAt, "the data still has the check");
	for (const l of mac) assert.doesNotMatch(l, /check|\d\d:\d\d/);
	assert.equal(mac[2][0], "✗");
	assert.ok(SUBAGENT_SPINNER_FRAMES.includes(mac[0][0]));
});

for (const [layout, viewport] of [["iPhone", { width: 402, height: 874 }], ["iPad", { width: 1180, height: 820 }], ["monitor", { width: 1920, height: 1080 }]]) {
	test(`phone helper rows (${layout}) are the Mac rows and spin with the Mac frames`, async t => {
		const token = "k".repeat(32), hub = await startRemoteHub({ token, port: 0 }), browser = await chromium.launch();
		t.after(async () => { await browser.close(); await hub.close(); });
		const base = `http://127.0.0.1:${hub.port}`;
		await fetch(`${base}/agent/s1`, { method: "PUT", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify({ name: "work", named: true, cwd: "/tmp", busy: true, messages: [{ id: "m", role: "user", text: "go" }], subagents: rows, screen: screenRows({ subagents: rows }) }) });
		const page = await browser.newPage({ viewport, hasTouch: true });
		await page.addInitScript(() => { localStorage.phiWs = JSON.stringify({ insp: true }); /* brook 11-26: these rows live in the inspector now */ localStorage.phiRemoteSession = "s1"; });
		await page.goto(`${base}/#token=${token}`); await openInspector(page);
		await page.waitForSelector("#helpers .sa-row");
		const texts = (await page.locator("#helpers .sa-row").allTextContents()).map(s => s.replace(/\s+/g, " ").trim());
		const strip = s => s.slice(1).replace(/\s+/g, " ").replace(/\b(\d+m)?\d+s\b/, "T").trim(); // the clock ticks between the two renders
		assert.deepEqual(texts.map(strip), mac.map(strip), "same text, no check");
		assert.equal(texts[2][0], "✗", "same glyph for a failed row");
		const seen = new Set();
		for (let i = 0; i < 6; i++) { seen.add(await page.locator("#helpers .sa-row .spin").first().textContent()); await page.waitForTimeout(SUBAGENT_SPINNER_INTERVAL_MS / 2); }
		for (const f of seen) assert.ok(SUBAGENT_SPINNER_FRAMES.includes(f), `Mac frame: ${f}`);
		assert.ok(seen.size > 1, "it moves");
		const spinFrames = await page.evaluate(() => [...SPIN]);
		assert.deepEqual(spinFrames, SUBAGENT_SPINNER_FRAMES);
	});
}

// brook 11-17 later: "the ui still weird in ipad dude. Still each subagent shows check time. Pls ensure everything is
// consistent, for ipad/iphone with the pi in mac". One idle session state with 2 running workers, a plan, the status
// row and the footer: the phone (iPhone 402, iPad 1180) shows the Mac text for each part, and exactly one check time.
const { liveSession } = await jiti.import("../../plugins/core/live-session.ts");
const { todoPart, statusPart } = await jiti.import("../../plugins/core/screen-state.ts");
const { statusText } = await jiti.import("../../plugins/job/index.ts");
const running = rows.slice(0, 2);
const macStatus = statusText(0, 2, t(5));
const { renderTodoList } = await jiti.import("../../plugins/todo/todo-list.ts");
const todo = todoPart([{ id: 1, text: "find drift", status: "done" }, { id: 2, text: "fix rows", status: "active" }, { id: 3, text: "ship", status: "pending" }]);
const footer = { metrics: "CH 73.1% 58.2%/220k", right: "claude-opus-5-5 low", status: macStatus };
const live = liveSession({ busy: false, jobs: 0, screen: screenRows({ todo, status: statusPart(macStatus, false), subagents: running }), footer, subagents: running });
for (const [layout, viewport] of [["iPhone", { width: 402, height: 874 }], ["iPad", { width: 1180, height: 820 }]]) {
	test(`whole page (${layout}): working line, status row, workers, plan, footer read as on the Mac, one check time`, async t => {
		const token = "p".repeat(32), hub = await startRemoteHub({ token, port: 0 }), browser = await chromium.launch();
		t.after(async () => { await browser.close(); await hub.close(); });
		const base = `http://127.0.0.1:${hub.port}`;
		await fetch(`${base}/agent/s1`, { method: "PUT", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify({ name: "work", named: true, cwd: "/tmp", busy: false, messages: [{ id: "m", role: "user", text: "go" }], ...live }) });
		const page = await browser.newPage({ viewport, hasTouch: true });
		await page.addInitScript(() => { localStorage.phiWs = JSON.stringify({ insp: true }); /* brook 11-26: these rows live in the inspector now */ localStorage.phiRemoteSession = "s1"; });
		await page.goto(`${base}/#token=${token}`); await openInspector(page);
		await page.waitForSelector("#helpers .sa-row");
		await page.waitForTimeout(300);
		const vis = async sel => page.$$eval(sel, els => els.filter(e => e.offsetParent !== null).map(e => e.textContent.replace(/\s+/g, " ").trim()));
		const body = (await page.evaluate(() => document.body.innerText));
		assert.equal((body.match(/check \d\d:\d\d/g) || []).length, 1, `one check time on the page:\n${body}`);
		// brook 12-03: the Mac's status rides the one strip as parts (helpers count + check), never the spinner.
		const strip = (await vis("#wsStrip button")).join(" ");
		assert.match(strip, /2 helpers.*check \d\d:\d\d/, `strip carries the status: ${strip}`);
		const workers = await vis("#helpers .sa-row");
		assert.deepEqual(workers.map(w => w.slice(1).replace(/\b(\d+m)?\d+s\b/, "T").trim()), widgetLines(jobs.slice(0, 2), plain, 200, Date.now()).map(l => l.slice(1).replace(/\s+/g, " ").replace(/\b(\d+m)?\d+s\b/, "T").trim()));
		const foot = (await vis("#piFooter")).join(" ");
		const active = renderTodoList(todo.items, 200).find(l => l.startsWith("> "));
		assert.equal(`> 2 ${await page.locator("#todoNow").textContent()}`, active, "plan line");
		for (const s of [footer.metrics, footer.right]) assert.ok(foot.includes(s), `footer has ${s}: ${foot}`);
	});
}
