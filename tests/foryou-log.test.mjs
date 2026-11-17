// @area 4u @speed slow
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
import { filterLog, readableText, shortError, feedbackForPrompt, addFeedback } from "../plugins/foryou/filter-log.ts";
import { filterPrompt } from "../plugins/foryou/forward.ts";
import { forYouHub, forYouRelayAllowed } from "../plugins/foryou/hub.ts";
import { startRemoteHub } from "../plugins/remote/hub/remote-hub.ts";
import { relayAllowed } from "../plugins/remote/relay/remote-relay-agent.ts";
import { registerHubPlugin } from "../plugins/core/hub-plugin.ts";

// The fixture is written relative to the real clock, whole hours (rule drops group per hour): the phone test goes through the hub, which counts "last 24 h" from now.
const NOW = Math.ceil(Date.now() / 3_600_000) * 3_600_000, SHIFT = NOW - Date.parse("2026-11-15T11:00:00Z");
const at = iso => new Date(Date.parse(iso) + SHIFT).toISOString();
const tmp = () => {
	const d = mkdtempSync(join(tmpdir(), "fy-log-")); mkdirSync(join(d, "memory"), { recursive: true });
	const W = "WeChat group not on the work list (wechatWorkGroups)";
	const j = [
		{ at: at("2026-11-15T10:01:00.000Z"), kind: "filter", source: "Feishu: G", sourceKey: "feishu:oc_1", fresh: [{ id: "1", sender: "B", text: "can you review?" }], verdict: { pass: true, why: "asks brook", ids: ["1"] } },
		{ at: at("2026-11-15T10:10:00.000Z"), kind: "filter", source: "WeChat: A", sourceKey: "wechat:a@chatroom", fresh: [{ id: "2", sender: "x", text: "hi" }], verdict: { pass: false, why: W, ids: [] } },
		{ at: at("2026-11-15T10:12:00.000Z"), kind: "filter", source: "WeChat: B", sourceKey: "wechat:b@chatroom", fresh: [{ id: "3", sender: "y", text: '<msg><appmsg appid=""><title>Art class</title><des>Sunday 2pm</des></appmsg></msg>' }, { id: "4", sender: "y", text: "ok" }], verdict: { pass: false, why: W, ids: [] } },
		{ at: at("2026-11-15T10:20:00.000Z"), kind: "error", source: "WeChat: C", sourceKey: "wechat:c", error: "Command failed: wechat-cli msg get_message {\"talker\":\"c\"}\n" },
		{ at: at("2026-11-15T10:30:00.000Z"), kind: "filter", source: "Feishu: Bugs", sourceKey: "feishu:oc_2", fresh: [{ id: "5", sender: "bot", text: '<card title="Updated">**fixed** [log](https://x.y/z)</card>' }], verdict: { pass: false, why: "Bug collector only confirms an update", ids: [] } },
		{ at: at("2026-11-15T10:40:00.000Z"), kind: "judge", source: "Gmail", sourceKey: "gmail:inbox", fresh: [{ id: "6", sender: "PC", text: "review due" }], verdict: { alerts: [{ title: "Review due Fri" }], update: [], close: [] } },
		{ at: at("2026-11-15T10:40:01.000Z"), kind: "acted", batch: `${at("2026-11-15T10:40:00.000Z")}|gmail:inbox`, cards: [{ id: "c2", did: "new" }] },
	];
	writeFileSync(join(d, "judgments.jsonl"), j.map(x => JSON.stringify(x)).join("\n") + "\n");
	writeFileSync(join(d, "inbox.jsonl"), [{ id: "c1", at: at("2026-11-15T10:05:00.000Z"), title: "Review PR for B", source: "Feishu: G", sourceKey: "feishu:oc_1", status: "pending" }, { id: "c2", at: at("2026-11-15T10:40:00.500Z"), title: "Review due Fri", source: "Gmail", sourceKey: "gmail:inbox", status: "pending" }].map(x => JSON.stringify(x)).join("\n") + "\n");
	return d;
};

test("log: kinds, grouped rule drops, readable text, short errors, exact vs likely 4u actions, 24 h stats", () => {
	const { rows, stats } = filterLog(tmp(), { now: NOW });
	assert.deepEqual(rows.map(r => [r.source, r.kind]), [["Gmail", "passed"], ["Feishu: Bugs", "model"], ["WeChat: C", "error"], ["WeChat: B", "rule"], ["Feishu: G", "passed"]]);
	assert.equal(rows[3].group.length, 2, "two rule drops in one hour fold into one row");
	assert.deepEqual(rows[0].acts, [{ id: "c2", title: "Review due Fri", did: "new", exact: true }]);
	assert.deepEqual(rows[4].acts.map(a => [a.title, a.exact]), [["Review PR for B", false]], "inferred link is marked");
	assert.equal(rows[2].why, "wechat-cli msg get_message failed");
	assert.equal(readableText('<msg><appmsg><title>Art class</title><des>Sunday 2pm</des></appmsg></msg>'), "[link] Art class - Sunday 2pm");
	assert.equal(rows[1].msgs[0].text, "[Updated] fixed log");
	assert.equal(shortError("pi exited 143"), "model run killed");
	assert.deepEqual(stats, { in: 6, batches: 6, passed: 2, model: 1, rule: 2, cards: 2, errors: 1 });
});

test("feedback: written to filter-feedback.jsonl and shown to the cheap filter", () => {
	const d = tmp(), row = filterLog(d, { now: NOW, group: false }).rows.find(r => r.source === "WeChat: A");
	assert.equal(addFeedback(row.id, "should-pass", d).ok, true);
	assert.equal(addFeedback("nope", "noise", d).ok, false);
	const line = JSON.parse(readFileSync(join(d, "filter-feedback.jsonl"), "utf8").trim());
	assert.equal(line.label, "should-pass"); assert.equal(line.sourceKey, "wechat:a@chatroom");
	const fb = feedbackForPrompt("wechat:a@chatroom", d);
	assert.match(fb, /Dropped but should have passed \(WeChat: A\): x: hi/);
	assert.match(filterPrompt({ me: "b", source: { name: "S", kind: "wechat" }, context: [], fresh: [], memory: "", lines: "", feedback: fb }), /brook corrected these earlier calls[\s\S]*should have passed/);
	assert.equal(filterLog(d, { now: NOW }).rows.find(r => r.group?.some(g => g.id === row.id) || r.id === row.id) !== undefined, true);
});

test("daemon writes an acted line with the card ids after its judge, and the filter reads feedback", () => {
	const src = readFileSync(new URL("../plugins/foryou/daemon.ts", import.meta.url), "utf8");
	assert.match(src, /judged\(\{ at: judgeAt, kind: "judge"/);
	assert.match(src, /actedCards\.push\(\{ id: it\.id, did: "new" \}\)/);
	assert.match(src, /judged\(\{ kind: "acted", batch: `\$\{judgeAt\}\|\$\{key\}`, cards: actedCards \}\)/);
	assert.match(src, /feedback: feedbackForPrompt\(key, P\.dir\)/);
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
		const link = page.locator("#filteredLink");
		await link.waitFor({ state: "attached" });
		await link.evaluate(el => el.click());
		const rows = page.locator(".lg-row:visible");
		await rows.first().waitFor();
		assert.equal(await rows.count(), 5);
		assert.match(await page.locator(".lg-stats:visible").textContent(), /6.*messages in.*2.*passed.*1.*model drops.*2.*rule drops.*2.*cards.*1.*errors/);
		assert.match(await rows.nth(0).textContent(), /Gmail.*PASSED.*→ 4u: new card, Review due Fri/);
		assert.match(await rows.nth(3).textContent(), /2 batches from 2 chats.*RULE DROP.*2 msgs|2 batches from 2 chats.*RULE DROP/);
		assert.match(await rows.nth(4).textContent(), /\(likely\)/);
		await page.locator('.lg:visible [data-lg-kind="model"]').click();
		assert.equal(await rows.count(), 1);
		assert.match(await rows.first().textContent(), /MODEL DROP/);
		await rows.first().locator(".lg-sum").click();
		await page.getByText("[Updated] fixed log").first().waitFor();
		await rows.first().getByRole("button", { name: "Should have passed" }).click();
		await page.waitForFunction(() => [...document.querySelectorAll("[data-lg-fb]")].some(b => b.textContent === "Marked"));
		assert.match(readFileSync(join(d, "filter-feedback.jsonl"), "utf8"), /"label":"should-pass"/);
		const over = await page.evaluate(w => [...document.querySelectorAll(".lg-row")].filter(r => r.offsetParent && r.getBoundingClientRect().right > w + 1).length, viewport.width);
		assert.equal(over, 0, "fits the width");
		const chips = await page.locator(".lg-chips:visible").boundingBox(), back = await page.locator(".fy-back:visible, #closeForYou:visible").first().boundingBox().catch(() => null);
		if (back && chips) assert.ok(chips.y >= back.y + back.height - 1 || chips.y + chips.height <= back.y + 1 || back.x >= chips.x + chips.width, "chips do not run under the Feed button");
		await page.locator('.lg:visible [data-lg-kind="all"]').click();
		await page.screenshot({ path: `.shots/feedlog-${layout}-${viewport.width}.png` });
		assert.deepEqual(errors, []);
	});
}
