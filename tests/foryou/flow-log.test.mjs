// @area 4u @speed pr
// brook 11-15: "use it as some log, like to see what messages come in, how they filtered, which dropped, which in, how
// updated, so that i can know how to iterate". The 4u feed page IS the log: one row per batch, newest first, PASSED /
// MODEL DROP / RULE DROP / ERROR with the why and what 4u did (exact from the daemon's "acted" line, else marked likely).
// Repeated rule drops in one hour fold into one row. Chips filter by kind; a stats line counts the last 24 h. Feedback
// ("Should have passed" on drops, "Noise" on passes) goes to filter-feedback.jsonl, which the cheap filter reads.
// "Filtered" in the drawer opens the same log.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as db from "../../plugins/foryou/db.ts";
import { filterLog, readableText, shortError, feedbackForPrompt, addFeedback } from "../../plugins/foryou/filter-log.ts";
import { forYouHub, forYouRelayAllowed } from "../../plugins/foryou/hub.ts";
import { startRemoteHub } from "../../plugins/remote/hub/remote-hub.ts";
import { relayAllowed } from "../../plugins/remote/transports/cloudflare/relay-agent.ts";
import { registerHubPlugin } from "../../plugins/shared/hub-plugin.ts";

// The fixture is written relative to the real clock, whole hours (rule drops group per hour): the phone test goes through the hub, which counts "last 24 h" from now.
const NOW = Math.ceil(Date.now() / 3_600_000) * 3_600_000, SHIFT = NOW - Date.parse("2026-11-15T11:00:00Z");
const at = iso => new Date(Date.parse(iso) + SHIFT).toISOString();
// brook 11-20 (2026-11-20): "redesign the 4u data model to be minimal": the log reads foryou.db (rounds + messages), no
// judgments.jsonl / filter-feedback.jsonl. One row per chat per round; source errors live on the round row.
const tmp = () => {
	const d = mkdtempSync(join(tmpdir(), "fy-log-")); mkdirSync(join(d, "memory"), { recursive: true });
	const round = (iso, msgs, errors = []) => {
		const r = db.startRound(d);
		db.saveMessages(msgs, r, d);
		db.endRound(r, { sources_read: 1, msgs_read: msgs.length, passed: 0, dropped: 0, items_open: 0, added: 0, merged: 0, closed: 0, errors, model: "", model_ms: 0, prompt_chars: 0 }, d);
		db.db(d).prepare("UPDATE rounds SET started=? WHERE id=?").run(at(iso), r);
	};
	const c2 = db.insertItem({ title: "Review due Fri", source: "Gmail", sourceKey: "gmail:inbox" }, d, { kind: "direct-prompt" });
	round("2026-11-15T10:01:00.000Z", [{ id: "1", source: "Feishu: G", sourceKey: "feishu:oc_1", time: "", sender: "B", text: "can you review?", verdict: "drop" }, { id: "2", source: "WeChat: A", sourceKey: "wechat:a@chatroom", time: "", sender: "x", text: "hi", verdict: "drop" }]);
	round("2026-11-15T10:20:00.000Z", [{ id: "5", source: "Feishu: Bugs", sourceKey: "feishu:oc_2", time: "", sender: "bot", text: '<card title="Updated">**fixed** [log](https://x.y/z)</card>', verdict: "drop" }], [{ source: "WeChat: C", error: "Command failed: wechat-cli msg get_message {\"talker\":\"c\"}\n" }]);
	round("2026-11-15T10:40:00.000Z", [{ id: "6", source: "Gmail", sourceKey: "gmail:inbox", time: "", sender: "PC", text: "review due", verdict: "pass", itemId: c2.id }]);
	return d;
};

test("log: one row per chat per round, readable text, short errors, the item 4u made, 24 h stats", () => {
	const { rows, stats } = filterLog(tmp(), { now: NOW });
	assert.deepEqual(rows.map(r => [r.source, r.kind]), [["Gmail", "passed"], ["Feishu: Bugs", "model"], ["WeChat: C", "error"], ["Feishu: G", "model"], ["WeChat: A", "model"]]);
	assert.deepEqual(rows[0].acts.map(a => [a.title, a.did, a.exact]), [["Review due Fri", "new", true]]);
	assert.equal(rows[2].why, "wechat-cli msg get_message failed");
	assert.equal(readableText('<msg><appmsg><title>Art class</title><des>Sunday 2pm</des></appmsg></msg>'), "[link] Art class - Sunday 2pm");
	assert.equal(rows[1].msgs[0].text, "[Updated] fixed log");
	assert.equal(shortError("pi exited 143"), "model run killed");
	assert.deepEqual(stats, { in: 4, batches: 5, passed: 1, model: 3, rule: 0, cards: 1, errors: 1 });
});

test("feedback: saved on the batch's messages in foryou.db and shown to the round prompt", () => {
	const d = tmp(), row = filterLog(d, { now: NOW }).rows.find(r => r.source === "WeChat: A");
	assert.equal(addFeedback(row.id, "should-pass", d).ok, true);
	assert.equal(addFeedback("nope", "noise", d).ok, false);
	assert.deepEqual(db.db(d).prepare("SELECT DISTINCT feedback FROM messages WHERE source_key='wechat:a@chatroom'").all().map(r => r.feedback), ["should-pass"]);
	assert.match(feedbackForPrompt("wechat:a@chatroom", d), /Dropped but should have passed \(WeChat: A\): x: hi/);
	assert.equal(filterLog(d, { now: NOW }).rows.find(r => r.id === row.id).feedback, "should-pass");
});


for (const [layout, viewport] of [["iPhone", { width: 402, height: 874 }], ["iPad", { width: 1180, height: 820 }], ["monitor", { width: 1920, height: 1080 }]]) {
	test(`phone page (${layout}): Filtered opens the log; chips filter; a row opens; feedback saves; fits`, async t => {
		const { chromium } = await import("playwright");
		const d = tmp(), token = "t".repeat(32);
		const hub = await startRemoteHub({ token, port: 0, home: d, plugins: [forYouHub({ dir: d })] });
		const browser = await chromium.launch();
		t.after(async () => { await browser.close(); await hub.close(); });
		registerHubPlugin("foryou", forYouHub({ dir: d }), forYouRelayAllowed);
		for (const [p, m] of [["/api/filter-log", "GET"], ["/api/filter-log/feedback", "POST"]]) assert.ok(relayAllowed(p, m), p);
		const page = await browser.newPage({ viewport, hasTouch: layout !== "monitor" });
		const errors = []; page.on("pageerror", e => errors.push(e.message));
		await page.goto(`http://127.0.0.1:${hub.port}/#token=${token}`);
		// brook 12-04: the Links section (Filtered) under Files is gone; the feed log opens with ⌘⇧E / openFeedLog.
		await page.waitForFunction(() => typeof openFeedLog === "function" && typeof token !== "undefined" && token);
		await page.evaluate(() => openFeedLog());
		const rows = page.locator(".lg-row:visible");
		await rows.first().waitFor();
		assert.equal(await rows.count(), 5);
		assert.match(await page.locator(".lg-stats:visible").textContent(), /4.*messages in.*1.*passed.*3.*model drops/);
		assert.match(await rows.nth(0).textContent(), /Gmail.*PASSED.*→ 4u: new card, Review due Fri/);
		await page.locator('.lg:visible [data-lg-kind="model"]').click();
		assert.equal(await rows.count(), 3);
		assert.match(await rows.first().textContent(), /MODEL DROP/);
		await rows.first().locator(".lg-sum").click();
		await rows.first().getByText("[Updated] fixed log").waitFor();
		await rows.first().getByRole("button", { name: "Should have passed" }).click();
		await page.waitForFunction(() => [...document.querySelectorAll("[data-lg-fb]")].some(b => b.textContent === "Marked"));
		assert.ok(db.db(d).prepare("SELECT 1 FROM messages WHERE feedback='should-pass'").get(), "saved in foryou.db");
		const over = await page.evaluate(w => [...document.querySelectorAll(".lg-row")].filter(r => r.offsetParent && r.getBoundingClientRect().right > w + 1).length, viewport.width);
		assert.equal(over, 0, "fits the width");
		const chips = await page.locator(".lg-chips:visible").boundingBox(), back = await page.locator("#closeForYou:visible").first().boundingBox().catch(() => null);
		if (back && chips) assert.ok(chips.y >= back.y + back.height - 1 || chips.y + chips.height <= back.y + 1 || back.x >= chips.x + chips.width, "chips do not run under the Feed button");
		await page.locator('.lg:visible [data-lg-kind="all"]').click();
		await page.screenshot({ path: `.shots/feedlog-${layout}-${viewport.width}.png` });
		assert.deepEqual(errors, []);
	});
}
