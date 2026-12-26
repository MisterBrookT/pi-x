// @area tools @speed pr
// @passes-on-base 2026-12-26: skips the page part on a phi whose Settings has no Behavior card; unchanged on one that has it
// Phi behavior settings: phone Settings > Behavior shows the knobs (brook 11-09). brook 12-06 (config PR 2): config.json is
// hand-edited only, so the phone shows the value and does not save it.
import test from "node:test";
import assert from "node:assert/strict";

import { setKnobs, tempKnobsHome } from "../helpers/knobs-file.mjs";
tempKnobsHome();
const { behavior } = await import("../../plugins/question/behavior.ts");
const { BROOK_ONLINE_MIN } = await import("../../plugins/shared/presence.ts");

// brook 11-18: "remove idle auto-close of sessions entirely": no idle-close row; sessions close only when brook closes them.
test("brook 11-09 'simplify': Settings > Behavior has no idle-close or question auto-pick row (brook 11-18)", () => {
	setKnobs(undefined);
	// brook 11-11: no auto-pick timer; the 30-min presence rule is fixed in code.
	assert.equal(BROOK_ONLINE_MIN, 30);
	assert.throws(() => behavior("autoCloseHours"), "idle close is gone");
	assert.throws(() => behavior("questionTimeoutMin"), "no longer a setting");
	setKnobs(undefined);
});

// Rule (brook 11-17): Settings > Behavior shows subagents.closeAfterSeconds (how long a finished subagent row stays).
test("11-17 brook: Settings > Behavior has subagents.closeAfterSeconds (60 s) from config.json", () => {
	setKnobs(undefined);
	assert.equal(behavior("subagentCloseSeconds"), 60);
	setKnobs({ subagents: { closeAfterSeconds: 300 } });
	assert.equal(behavior("subagentCloseSeconds"), 300);
	setKnobs(undefined);
});

let browser;
test.after(() => browser?.close());
for (const [layout, viewport] of [["iPhone", { width: 402, height: 874 }], ["iPad", { width: 1180, height: 820 }], ["monitor", { width: 1920, height: 1080 }]]) {
	test(`phone (${layout}): Settings > Behavior shows the knobs; a tap saves on the Mac`, async t => {
		// The card is being removed, phi's half first: its page without the card must not be held up by this test.
		const { remoteAppHtml } = await import("../../plugins/remote/web/build.ts");
		if (!remoteAppHtml.includes("/api/behavior")) return t.skip("this phi has no Behavior card");
		const { chromium } = await import("playwright");
		const { startRemoteHub } = await import("../../plugins/remote/hub/remote-hub.ts");
		const { behaviorHub, behaviorRelayAllowed } = await import("../../plugins/question/behavior.ts");
		const { relayAllowed } = await import("../../plugins/remote/transports/cloudflare/relay-agent.ts");
		const { registerHubPlugin } = await import("../../plugins/shared/hub-plugin.ts");
		setKnobs({});
		registerHubPlugin("behavior", behaviorHub(), behaviorRelayAllowed);
		assert.ok(relayAllowed("/api/behavior", "POST") && relayAllowed("/api/behavior", "GET"), "relay forwards it");
		const token = "b".repeat(32), hub = await startRemoteHub({ token, port: 0, plugins: [behaviorHub()] });
		browser ??= await chromium.launch(); // test audit 2026-12-14: one Chromium for the three layouts (was one launch each)
		t.after(() => hub.close());
		const base = `http://127.0.0.1:${hub.port}`;
		await fetch(`${base}/agent/s1`, { method: "PUT", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify({ name: "work", named: true, cwd: "/tmp", busy: false, messages: [{ id: "u", role: "user", text: "hi" }] }) });
		const page = await browser.newPage({ viewport, hasTouch: true });
		t.after(() => page.close());
		const errors = []; page.on("pageerror", e => errors.push(e.message));
		await page.addInitScript(() => { localStorage.phiRemoteSession = "s1"; });
		await page.goto(`${base}/#token=${token}`);
		await page.getByText("hi", { exact: true }).waitFor();
		await page.evaluate(() => showAppearance());
		if (layout !== "iPhone") await page.locator('[data-set-nav="behavior"]').click();
		const q = page.locator('[data-behavior="subagentCloseSeconds"]');
		await q.first().waitFor();
		assert.equal(await page.locator('[data-behavior="questionTimeoutMin"]').count(), 0, "question auto-pick is not a setting");
		assert.equal(await page.locator('[data-behavior="autoCloseHours"]').count(), 0, "11-18: no idle-close setting");
		assert.doesNotMatch(await page.locator("#set-behavior").innerText(), /always wait/);
		assert.equal(await page.locator('[data-behavior="subagentCloseSeconds"][aria-checked="true"]').textContent(), "60 s", "11-17: subagent rows close time");
		await page.locator('#set-behavior').scrollIntoViewIfNeeded();
		await page.screenshot({ path: `.shots/behavior-${layout}.png` });
		await page.locator('[data-behavior="subagentCloseSeconds"][data-value="10"]').click();
		await page.waitForFunction(() => document.querySelector('[data-behavior="subagentCloseSeconds"][aria-checked="true"]')?.textContent === "60 s");
		assert.equal(behavior("subagentCloseSeconds"), 60, "brook 12-06: the phone does not write config.json");
		assert.deepEqual(errors, []);
	});
}
