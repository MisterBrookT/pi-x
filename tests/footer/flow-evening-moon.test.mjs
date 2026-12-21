// @area ui-phone @speed pr
// brook 12-16: "Footer: replace the 'evening: wrap up' text with one small moon icon (same spot, same rule: only in the
// evening; tooltip 'evening' on the page). Remove the output speed (tok/s) from the footer and its code; keep the
// cache-hit rate and context." End to end: the Mac footer plugin builds the footer from real statuses and a finished
// reply, the phone page draws it. One case per layout: iPhone 402, iPad 1180, monitor 1920.
import { withPhiHost } from "./phi-host.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
process.env.PHI_HOME = mkdtempSync(join(tmpdir(), "phi-moon-"));
const { launch, settle, startFakeHub, STATE } = await import("../helpers/ui-net.mjs");
const jiti = (await import("jiti")).createJiti(import.meta.url);
const { remoteAppHtml } = await import("../../plugins/remote/web/build.ts");
const { default: footer } = await jiti.import("../../plugins/footer/index.ts");
const { phoneFooter } = await jiti.import("../../plugins/core/screen-state.ts");
const { healthStatus } = await jiti.import("../../plugins/health/index.ts");
const { loadConfig } = await jiti.import("../../plugins/health/rules.ts");

const LAYOUTS = { iphone: { width: 402, height: 874, mobile: true }, ipad: { width: 1180, height: 820, mobile: true }, monitor: { width: 1920, height: 1080, mobile: false } };
const at = h => new Date(2026, 10, 4, h); // a Wednesday

/** The Mac footer after one finished reply (300 output tokens over 5 s), with the health status of the hour given. */
async function macFooter(t, hour) {
	const handlers = new Map(), statuses = new Map();
	const health = healthStatus(at(hour), loadConfig());
	if (health) statuses.set("phi-health", health);
	const pi = { events: { on() {}, emit() {} }, on: (n, f) => handlers.set(n, [...(handlers.get(n) ?? []), f]), registerCommand() {}, registerShortcut() {}, registerTool() {}, registerFlag() {}, getFlag() {}, appendEntry() {}, sendMessage() {} };
	withPhiHost(pi); footer(pi);
	let fac;
	const usage = { input: 1000, output: 300, cacheRead: 9000, cacheWrite: 0, cost: { total: 0 } };
	const reply = { role: "assistant", usage, timestamp: Date.now() - 5000, content: [] };
	const entries = [{ type: "message", id: "a", message: reply }];
	const ctx = { hasUI: true, cwd: "/tmp/demo", sessionManager: { getSessionId: () => "s", getSessionFile: () => undefined, getLeafId: () => "a", getEntries: () => entries, getBranch: () => entries }, ui: { setFooter: f => { fac = f; }, setWidget() {}, setStatus() {}, setWorkingMessage() {} }, model: { provider: "anthropic", id: "claude-opus", name: "Opus", contextWindow: 200000 }, getContextUsage: () => ({ tokens: 10000, contextWindow: 200000, percent: 5 }) };
	for (const h of handlers.get("session_start") ?? []) await h({}, ctx);
	const f = fac({ requestRender() {} }, { fg: (_c, s) => s }, { getExtensionStatuses: () => statuses, onBranchChange: () => () => {}, getGitBranch: () => undefined });
	for (const h of handlers.get("message_start") ?? []) await h({ message: reply }, ctx);
	for (const h of handlers.get("message_end") ?? []) await h({ message: reply }, ctx);
	await new Promise(r => setImmediate(r));
	const mac = f.render(200).join("\n");
	t.after(() => f.dispose());
	return { mac, phone: phoneFooter() };
}

test("healthStatus: the moon in the evening, nothing in the day", () => {
	assert.equal(healthStatus(at(21), loadConfig()), "☾");
	assert.equal(healthStatus(at(12), loadConfig()), "");
});

for (const [vp, v] of Object.entries(LAYOUTS)) test(`phone footer (${vp} ${v.width}): moon with tooltip 'evening' only in the evening; no tok/s; cache hit and context stay`, async t => {
	const hub = await startFakeHub(remoteAppHtml), browser = await launch();
	t.after(async () => { await browser.close(); await hub.close(); });
	for (const [hour, evening] of [[21, true], [12, false]]) {
		const { mac, phone } = await macFooter(t, hour);
		assert.doesNotMatch(mac, /tok\/s|wrap up/, "Mac footer");
		assert.match(mac, /CH /, "cache hit stays");
		assert.match(mac, /5\.0%\/200k/, "context stays");
		assert.equal(mac.includes("☾"), evening, "Mac footer moon");
		hub.state.details.work.footer = { ...STATE.details.work.footer, ...phone };
		const ctx = await browser.newContext({ viewport: { width: v.width, height: v.height }, hasTouch: v.mobile, reducedMotion: "reduce", colorScheme: "light", locale: "en-US" });
		const page = await ctx.newPage();
		await page.clock.setFixedTime(new Date(STATE.now));
		await page.addInitScript(() => { localStorage.phiRemoteSession = "work"; });
		await page.goto(`${hub.base}/#token=${"t".repeat(32)}`);
		await page.waitForSelector("#piFooter .pf-stat");
		await settle(page);
		const text = await page.locator("#piFooter").textContent();
		assert.doesNotMatch(text, /tok\/s|wrap up/, `${hour}:00 page footer`);
		assert.match(text, /CH /);
		const moon = page.locator('#piFooter [title="evening"]');
		assert.equal(await moon.count(), evening ? 1 : 0, `${hour}:00 moon`);
		if (evening) { assert.equal((await moon.textContent()).trim(), "☾"); assert.ok(await moon.isVisible()); }
		await ctx.close();
	}
});
