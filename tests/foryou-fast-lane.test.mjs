import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { feishuAskChats, wechatAskChats, toUnix, underBudget, fromKnown } from "../plugins/foryou/fast-lane.ts";
import { addLive, readLive } from "../plugins/foryou/live-strip.ts";
import { forYouHub, forYouRelayAllowed } from "../plugins/foryou/hub.ts";
import { startRemoteHub } from "../plugins/remote/remote-hub.ts";
import { relayAllowed } from "../plugins/remote/remote-relay-agent.ts";
import { registerHubPlugin } from "../plugins/core/hub-plugin.ts";

test("fast lane, Feishu: one source per chat with an @/DM newer than its cursor", () => {
	const json = { data: { messages: [
		{ chat_id: "oc_g", chat_name: "News", chat_type: "group", create_time: "2026-10-28 16:01" },
		{ chat_id: "oc_g", chat_name: "News", chat_type: "group", create_time: "2026-10-28 16:05" },
		{ chat_id: "oc_dm", chat_type: "p2p", sender: { name: "Noel" }, create_time: "2026-10-28 16:20" },
		{ chat_id: "oc_old", chat_name: "Old", chat_type: "group", create_time: "2026-10-28 15:00" },
	] } };
	const cur = { "feishu:oc_old@t": "2026-10-28 15:10" };
	assert.deepEqual(feishuAskChats(json, k => cur[`${k}@t`]).map(s => [s.id, s.name, s.chat]), [["oc_g", "News", undefined], ["oc_dm", "Noel", "private"]]);
});

test("fast lane, WeChat: private chats and @-me groups with something new not from brook; plain groups wait", () => {
	const sessions = [
		{ username: "wxid_a", chat: "Reese", chat_type: "private", timestamp: 2000, last_sender: "" },
		{ username: "wxid_b", chat: "seen", chat_type: "private", timestamp: 1000, last_sender: "" },
		{ username: "wxid_c", chat: "mine", chat_type: "private", timestamp: 3000, last_sender: "brookzz" },
		{ username: "1@chatroom", chat: "team", chat_type: "group", timestamp: 3000, summary: "[有人@我] 看一下" },
		{ username: "2@chatroom", chat: "chat", chat_type: "group", timestamp: 3000, summary: "哈哈" },
		{ username: "gh_x", chat: "official", chat_type: "private", timestamp: 3000 },
	];
	const out = wechatAskChats({ data: { sessions } }, k => (k === "wechat:wxid_b" ? 1000 : 0));
	assert.deepEqual(out.map(s => s.id), ["wxid_a", "1@chatroom"]);
});

test("fast lane: time parse, judge budget, Gmail only from known people", () => {
	assert.equal(toUnix("2026-10-28 16:00", 8), Date.parse("2026-10-28T08:00:00Z") / 1000);
	const log = [];
	for (let i = 0; i < 3; i++) { assert.ok(underBudget(log, 1000 + i, 3)); log.push(1000 + i); }
	assert.equal(underBudget(log, 2000, 3), false);
	assert.equal(underBudget(log, 1000 + 3_600_001 + 5, 3), true, "an hour later the budget is back");
	assert.deepEqual(fromKnown([{ id: "1", sender: "魏然", time: "", text: "" }, { id: "2", sender: "Newsletter", time: "", text: "" }], ["魏然"]).map(m => m.id), ["1"]);
});

test("daemon: fast tick every ~1 min on shared cursors; asks mid-thread go onto the live strip, the batch waits (brook 11-03)", () => {
	const src = readFileSync(new URL("../plugins/foryou/daemon.ts", import.meta.url), "utf8");
	assert.match(src, /tick\(cfg, true\)/);
	assert.match(src, /fastSources\(cfg, state/);
	assert.match(src, /underBudget\(fastJudged, Date\.now\(\), fastBudget\(\)\)/);
	assert.match(src, /const plan = midThreadPlan\(forwards, active, personalQuiet\);/);
	assert.match(src, /addLive\(P\.dir/);
	assert.match(src, /mine\.length && !forced\.length \? \{ own: true \}/, "his own reply is marked");
	assert.match(readFileSync(new URL("../plugins/foryou/forward.ts", import.meta.url), "utf8"), /strip: forwards\.filter\(f => !f\.own\)/, "his own reply is held but makes no strip row");
});

test("hub: live strip in /api/foryou; Reply now tells For you, Later only clears; relay-allowed", async (t) => {
	const d = mkdtempSync(join(tmpdir(), "fy-live-")); mkdirSync(join(d, "memory")); writeFileSync(join(d, "inbox.jsonl"), "");
	const a = addLive(d, { source: "WeChat: Noel", sourceKey: "wechat:wxid_k", why: "Noel asks for the CSV" });
	addLive(d, { source: "Feishu: G", sourceKey: "feishu:oc_g", why: "@brook review" });
	const token = "t".repeat(32), told = [];
	const hub = await startRemoteHub({ token, port: 0, home: d, plugins: [forYouHub({ dir: d, start: async m => { told.push(m); } })] });
	t.after(() => hub.close());
	registerHubPlugin("foryou", forYouHub({ dir: d }), forYouRelayAllowed);
	const call = (p, m = "GET") => fetch(`http://127.0.0.1:${hub.port}${p}`, { method: m, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, ...(m === "POST" ? { body: "{}" } : {}) });
	assert.deepEqual((await (await call("/api/foryou")).json()).live.map(x => x.why), ["Noel asks for the CSV", "@brook review"]);
	assert.equal((await call(`/api/foryou/live/${a.id}/reply`, "POST")).status, 200);
	assert.match(told.join("\n"), /Reply now\] WeChat: Noel .*Noel asks for the CSV/);
	const b = readLive(d)[0];
	assert.equal((await call(`/api/foryou/live/${b.id}/later`, "POST")).status, 200);
	assert.equal(told.length, 1, "later does not wake For you");
	assert.deepEqual(readLive(d), []);
	assert.equal((await call(`/api/foryou/live/nope/show`, "POST")).status, 404);
	assert.ok(relayAllowed(`/api/foryou/live/${a.id}/show`, "POST"));
});

for (const [layout, viewport] of [["iPhone", { width: 402, height: 874 }], ["iPad", { width: 1180, height: 820 }], ["monitor", { width: 1920, height: 1080 }]]) {
	test(`phone (${layout}): live strip in the For you chat only; one line each (who bold, gist, muted source); tap = Show, × = Close, reply arrow on hover/swipe; Do all`, async (t) => {
		const { chromium } = await import("playwright");
		const d = mkdtempSync(join(tmpdir(), "fy-lvw-")); mkdirSync(join(d, "memory")); writeFileSync(join(d, "inbox.jsonl"), "");
		// Mac order is newest first (brook 11-09: the phone draws the Mac strip), so Noel, added last, leads.
		addLive(d, { source: "WeChat: Parker", sourceKey: "wechat:a", why: "Parker asks about Friday" }, Date.now() - 2000);
		addLive(d, { source: "Feishu: G", sourceKey: "feishu:oc_g", why: "@brook review the deck" }, Date.now() - 1000);
		addLive(d, { source: "WeChat: Noel", sourceKey: "wechat:wxid_k", why: "Noel asks for the CSV" });
		const token = "l".repeat(32);
		const hub = await startRemoteHub({ token, port: 0, home: d, plugins: [forYouHub({ dir: d })] });
		const browser = await chromium.launch();
		t.after(async () => { await browser.close(); await hub.close(); });
		const base = `http://127.0.0.1:${hub.port}`, h = { authorization: `Bearer ${token}` };
		await fetch(`${base}/agent/pix-foryou`, { method: "PUT", headers: h, body: JSON.stringify({ name: "For you", named: true, cwd: d, busy: false, messages: [{ id: "m", role: "assistant", text: "Morning chat" }] }) });
		await fetch(`${base}/agent/s1`, { method: "PUT", headers: h, body: JSON.stringify({ name: "work", named: true, cwd: d, busy: false, messages: [{ id: "w", role: "user", text: "work chat" }] }) });
		const page = await browser.newPage({ viewport, hasTouch: layout !== "monitor" });
		const errors = []; page.on("pageerror", e => errors.push(e.message));
		const posts = []; page.on("request", r => { if (r.method() === "POST" && r.url().includes("/api/foryou/live/")) posts.push(new URL(r.url()).pathname); });
		await page.addInitScript(() => { localStorage.pixRemoteSession = "pix-foryou"; localStorage.pixFyView = "chat"; });
		await page.goto(`${base}/#token=${token}`);
		await page.getByText("Morning chat").waitFor();
		const strip = page.locator("#liveStrip"), rows = strip.locator(".lv");
		await rows.nth(2).waitFor();
		assert.match((await strip.locator(".lv-h").textContent()).trim(), /^For you 3\s*Do all$/  /* brook 11-09: the Mac count */);
		assert.equal(await rows.first().locator("p b").textContent(), "Noel");
		assert.match(await rows.first().locator("p").textContent(), /^Noel\s+Noel asks for the CSV$/  /* the Mac line text (brook 11-09) */);
		assert.equal(await strip.getByText(/Reply now|Show|Later/).count(), 0, "no text buttons");
		for (const r of await rows.all()) assert.ok((await r.boundingBox()).height < 60, "one line");
		const sb = await strip.boundingBox(), ib = await page.locator("#input").boundingBox();
		assert.ok(sb.y + sb.height <= ib.y + 2 && sb.x >= 0 && sb.x + sb.width <= viewport.width + 1, "above the input, fits");
		assert.equal(await rows.first().locator(".lv-reply").isVisible(), false, "reply arrow hidden until hover/swipe");
		await page.screenshot({ path: `.shots/live-${layout}.png` });
		// × = Close; tap the row = Show; reply arrow (hover on a pointer, swipe on touch) = Reply now.
		await rows.nth(2).locator('[aria-label="Close"]').click();
		await page.waitForFunction(() => document.querySelectorAll("#liveStrip .lv").length === 2);
		await rows.nth(1).locator("p").click();
		await page.waitForFunction(() => document.querySelectorAll("#liveStrip .lv").length === 1);
		if (layout === "monitor") await rows.first().hover();
		else await rows.first().evaluate(el => { const T = (x) => [new Touch({ identifier: 1, target: el, clientX: x, clientY: 10 })]; el.dispatchEvent(new TouchEvent("touchstart", { bubbles: true, touches: T(300), changedTouches: T(300) })); el.dispatchEvent(new TouchEvent("touchend", { bubbles: true, touches: [], changedTouches: T(200) })); });
		await rows.first().locator(".lv-reply").click();
		assert.equal(await page.locator("#input").inputValue(), "↳ Reply: Noel: Noel asks for the CSV", "the pick lands in the input, editable");
		assert.equal(posts.length, 2, "nothing sent until he sends it");
		await page.locator("#form").evaluate(f => f.requestSubmit());
		await page.waitForFunction(() => document.getElementById("liveStrip").hidden);
		assert.deepEqual(posts.map(p => p.split("/").pop()), ["drop", "show", "reply"]);
		const q = await (await fetch(`${base}/agent/pix-foryou/next`, { headers: h })).json();
		assert.match(q.prompts.join("\n"), /Show\].*@brook review the deck[\s\S]*Reply now\].*Noel asks for the CSV/);
		// Do all: one call on the header.
		addLive(d, { source: "WeChat: A", sourceKey: "wechat:x", why: "x" }); addLive(d, { source: "WeChat: B", sourceKey: "wechat:y", why: "y" });
		await strip.getByRole("button", { name: "Do all" }).waitFor({ timeout: 8000 });
		await strip.getByRole("button", { name: "Do all" }).click();
		await page.waitForFunction(() => /For you is on it|not on the Mac yet/.test(document.getElementById("composerStatus").textContent));
		assert.equal(posts.at(-1), "/api/foryou/live/all/do");
		// Not in the feed or other sessions.
		await page.locator("#fyDog").click();
		await page.waitForFunction(() => document.getElementById("liveStrip").hidden);
		await page.locator("#fyDog").click();
		await page.evaluate(() => open("s1"));
		await page.getByText("work chat").waitFor();
		assert.equal(await strip.isHidden(), true, "only in the For you chat");
		assert.deepEqual(errors, []);
	});
}

test("live strip clears when handled: a loop made or closed for that chat; who/gist stored; Do all queues one turn", async (t) => {
	const { createItem, doneItem } = await import("../plugins/foryou/proactive-store.ts");
	const { clearLive } = await import("../plugins/foryou/live-strip.ts");
	const { parseFilter } = await import("../plugins/foryou/forward.ts");
	const d = mkdtempSync(join(tmpdir(), "fy-live2-")); mkdirSync(join(d, "memory")); writeFileSync(join(d, "inbox.jsonl"), "");
	const k = addLive(d, { source: "WeChat: Noel", sourceKey: "wechat:wxid_k", why: "他要十月的CSV", who: "Noel", gist: "asks for the October CSV" });
	assert.equal(readLive(d)[0].gist, "asks for the October CSV");
	addLive(d, { source: "Feishu: G", sourceKey: "feishu:oc_g", why: "x" });
	addLive(d, { source: "WeChat: Reese", sourceKey: "wechat:wxid_a", why: "y" });
	const it = createItem({ title: "Send Noel the CSV", why: "he asked", source: "WeChat: Noel", sourceKey: "wechat:wxid_k" }, d);
	assert.deepEqual(readLive(d).map(a => a.sourceKey), ["feishu:oc_g", "wechat:wxid_a"], "a loop made for the chat clears its row");
	assert.equal(clearLive("wechat:wxid_a", d), 1, "his own reply (daemon) clears the row");
	addLive(d, { source: "WeChat: Noel", sourceKey: "wechat:wxid_k", why: "again" });
	doneItem(it.id, d);
	assert.deepEqual(readLive(d).map(a => a.sourceKey), ["feishu:oc_g"], "closing that chat's loop clears it");
	assert.deepEqual(parseFilter('{"pass":true,"why":"他要CSV","ids":[],"who":"Noel","gist":"asks for the October CSV"}'), { pass: true, why: "他要CSV", ids: [], who: "Noel", gist: "asks for the October CSV" });
	const token = "t".repeat(32), told = [];
	const hub = await startRemoteHub({ token, port: 0, home: d, plugins: [forYouHub({ dir: d, start: async m => { told.push(m); } })] });
	t.after(() => hub.close());
	const r = await fetch(`http://127.0.0.1:${hub.port}/api/foryou/live/all/do`, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: "{}" });
	assert.deepEqual(await r.json(), { ok: true, count: 1 });
	assert.match(told.join("\n"), /Do all\][\s\S]*1\. x — Feishu: G \(source key feishu:oc_g\)/);
	assert.ok(relayAllowed("/api/foryou/live/all/do", "POST"));
});

test("daemon clears a chat's row when brook's own message is the newest there", () => {
	const src = readFileSync(new URL("../plugins/foryou/daemon.ts", import.meta.url), "utf8");
	assert.match(src, /repliedSince\(msgs, key,/);
	assert.match(src, /if \(fast\) \{ for \(const r of liveSourcesToCheck\(readLive\(P\.dir\), sources\)\)/, "every fast tick re-checks chats with a row");
	assert.match(src, /gist: f\.gist/);
});

test("Noel 10-28: a reply as brook in the group after his ask clears the row (agent-sent counts); before the ask it does not", async () => {
	const { repliedSince, liveSourcesToCheck } = await import("../plugins/foryou/live-strip.ts");
	const d = mkdtempSync(join(tmpdir(), "fy-live3-"));
	const key = "feishu:oc_news";
	const at = Date.now() - 60_000, hm = (ms) => new Date(ms + 8 * 3_600_000).toISOString().slice(0, 16).replace("T", " ");
	addLive(d, { source: "新闻/舆情交易", sourceKey: key, why: "Noel asks for earnings" }, at);
	const before = [
		{ id: "om_0", sender: "王小明", time: hm(at - 600_000), text: "earlier, before the ask" },
		{ id: "om_x100b612fc470cc88dddef5571f19a70", sender: "Noel", time: hm(at - 120_000), text: "@王小明 earnings?" },
	];
	assert.equal(repliedSince(before, key, "王小明", d, 8), false, "his earlier message does not count");
	const after = [...before, { id: "om_x100b612fd5428cb4ce465cc57bcca67", sender: "王小明", time: hm(at + 240_000), text: "这里是 earnings 结果 — sent by news-running" }];
	assert.equal(repliedSince(after, key, "王小明", d, 8), true);
	assert.deepEqual(readLive(d), []);
	assert.deepEqual(liveSourcesToCheck([{ id: "1", at: "", source: "WeChat: 陈静", sourceKey: "wechat:wxid_person26", why: "" }, { id: "2", at: "", source: "G", sourceKey: "feishu:oc_g", why: "" }, { id: "3", at: "", source: "mail", sourceKey: "gmail:x", why: "" }], [{ kind: "feishu", id: "oc_g", name: "G" }]),
		[{ kind: "wechat", id: "wxid_person26", name: "WeChat: 陈静" }]);
});

test("刘洋53 10-28: the judge decides who waits on whom from the last question and answer, uses names not he/she, and sees people cards", async () => {
	const { filterPrompt } = await import("../plugins/foryou/forward.ts");
	const fresh = [
		{ id: "1", sender: "brook", time: "2026-10-28 16:36", text: "晚上唱歌去不" },
		{ id: "2", sender: "陈静", time: "2026-10-28 16:40", text: "行，晚上不加班我跟你说" },
	];
	const memory = "x".repeat(2000) + "\n### Card people/刘洋53\n陈静: brook's best friend.";
	const p = filterPrompt({ me: "brook", source: { kind: "wechat", id: "wxid_person26", name: "WeChat: 陈静", chat: "private" }, context: [], fresh, memory, lines: "" });
	assert.match(p, /If brook asked and the other person answered "I'll tell you later",\s+nothing waits on brook/);
	assert.match(p, /use the name, never "he"\/"she"/);
	assert.match(p, /Card people\/刘洋53/, "people card reaches the judge (no longer cut at 1500 chars)");
});

test("Docs comments: a source with no filter; each new batch forwards (his own comments too), resolved ones skipped; rows show Do", async () => {
	const { adapters } = await import("../plugins/foryou/proactive-sources.ts");
	const { livePrompt } = await import("../plugins/foryou/live-strip.ts");
	const { fastSources } = await import("../plugins/foryou/fast-lane.ts");
	const d = mkdtempSync(join(tmpdir(), "fy-docs-")), file = join(d, "comments.jsonl");
	writeFileSync(file, [
		JSON.stringify({ id: "c1", author: "Oak", page: "/docs/use-cases", selector: "h2#hero", text: "Hide the 27B model here", note: "", status: "open", time: "2026-10-28 19:20" }),
		"not json",
		JSON.stringify({ id: "c2", author: "brook", page: "/docs/api", selector: "", text: "TypeSafe style", status: "resolved", time: "2026-10-28 19:21" }),
	].join("\n"));
	const src = { kind: "docs-comments", id: "kdocs", name: "Docs comments", always: true, file };
	const msgs = await adapters["docs-comments"].fetch(src);
	assert.deepEqual(msgs.map(m => [m.id, m.sender]), [["c1", "Oak"], ["c2", "brook"]]);
	assert.equal(msgs[0].text, "/docs/use-cases (h2#hero): Hide the 27B model here");
	assert.match(msgs[1].text, /\[resolved\]$/);
	assert.deepEqual(await adapters["docs-comments"].fetch({ ...src, file: join(d, "missing.jsonl") }), [], "no file yet: nothing, no error");
	const a = addLive(d, { source: "Docs comments", sourceKey: "docs-comments:kdocs", why: "1 new docs comments", who: "Oak", gist: "/docs/use-cases (h2#hero): Hide the 27B model here", verb: "do" });
	assert.match(livePrompt(a, "reply"), /^\[For you: brook tapped Do\][\s\S]*news-docs/);
	assert.ok((await fastSources({ sources: [src] }, {}, () => {})).some(s => s.kind === "docs-comments"), "read every fast tick");
	const daemon = readFileSync(new URL("../plugins/foryou/daemon.ts", import.meta.url), "utf8");
	assert.match(daemon, /if \(!state\[key\] && !src\.always\)/, "first comments are sent, not marked seen");
	assert.match(daemon, /else if \(src\.always\) raw = JSON\.stringify\(\{ pass: true/, "no model filter");
	assert.match(daemon, /&& !m\.resolved && !m\.test\)/, "resolved and test comments never forward or make a row");
	assert.match(daemon, /clearClosed\(key, r => openIds\.has\(r\), P\.dir\)\) log\(`live: \$\{src\.name\} cleared \(comments resolved\)`\)/);
	assert.match(daemon, /underBudget\(fastJudged, Date\.now\(\), fastBudget\(\)\)/, "budget read from Settings per use");
	assert.match(daemon, /const plan = midThreadPlan\(forwards, active, personalQuiet\);/, "mid-chat (brook 11-03): a strip row and a held batch, never a chat message");
});

for (const [layout, viewport] of [["iPhone", { width: 402, height: 874 }], ["iPad", { width: 1180, height: 820 }]]) {
	test(`phone (${layout}): a website review comment (verb do) shows a "Do" button that posts reply; other rows keep the arrow`, async t => {
		const { chromium } = await import("playwright");
		const d = mkdtempSync(join(tmpdir(), "fy-lvdo-")); mkdirSync(join(d, "memory")); writeFileSync(join(d, "inbox.jsonl"), "");
		addLive(d, { source: "Docs: kestrel", sourceKey: "pinpoint:kestrel", why: "Make the hero shorter", verb: "do" });
		addLive(d, { source: "WeChat: Noel", sourceKey: "wechat:wxid_k", why: "Noel asks for the CSV" });
		const token = "l".repeat(32);
		const hub = await startRemoteHub({ token, port: 0, home: d, plugins: [forYouHub({ dir: d })] });
		const browser = await chromium.launch();
		t.after(async () => { await browser.close(); await hub.close(); });
		const base = `http://127.0.0.1:${hub.port}`, h = { authorization: `Bearer ${token}` };
		await fetch(`${base}/agent/pix-foryou`, { method: "PUT", headers: h, body: JSON.stringify({ name: "For you", named: true, cwd: d, busy: false, messages: [{ id: "m", role: "assistant", text: "Morning chat" }] }) });
		const page = await browser.newPage({ viewport, hasTouch: true });
		const posts = []; page.on("request", r => { if (r.method() === "POST" && r.url().includes("/api/foryou/live/")) posts.push(new URL(r.url()).pathname); });
		await page.addInitScript(() => { localStorage.pixRemoteSession = "pix-foryou"; localStorage.pixFyView = "chat"; });
		await page.goto(`${base}/#token=${token}`);
		const rows = page.locator("#liveStrip .lv");
		await rows.nth(1).waitFor();
		const doRow = rows.filter({ hasText: "Make the hero shorter" }), other = rows.filter({ hasText: "Noel" });
		assert.equal((await doRow.locator(".lv-reply").textContent()).trim(), "Do");
		assert.equal(await doRow.locator(".lv-reply").getAttribute("aria-label"), "Do");
		assert.equal(await other.locator(".lv-reply").getAttribute("aria-label"), "Reply now");
		assert.equal(await doRow.locator(".lv-reply").isVisible(), true, "Do is always visible");
		await page.screenshot({ path: `.shots/live-do-${layout}.png` });
		await doRow.locator(".lv-reply").click();
		assert.match(await page.locator("#input").inputValue(), /^↳ Do: /);
		await page.locator("#form").evaluate(f => f.requestSubmit());
		await page.waitForFunction(() => document.querySelectorAll("#liveStrip .lv").length === 1);
		assert.ok(posts.some(p => /\/live\/[^/]+\/reply$/.test(p)), posts.join(","));
	});
}

test("docs watch: an append runs that source within ~300 ms, debounced, never overlapping; works before the file exists", async () => {
	const { watchDocs } = await import("../plugins/foryou/docs-watch.ts");
	const { appendFileSync } = await import("node:fs");
	const d = mkdtempSync(join(tmpdir(), "fy-watch-")), file = join(d, "kdocs", "comments.jsonl");
	let runs = 0, active = 0, maxActive = 0; const t0 = Date.now(); let first = 0;
	const stop = watchDocs(file, async () => { runs++; if (!first) first = Date.now() - t0; active++; maxActive = Math.max(maxActive, active); await new Promise(r => setTimeout(r, 400)); active--; }, 100);
	await new Promise(r => setTimeout(r, 50));
	appendFileSync(file, '{"id":"a"}\n'); appendFileSync(file, '{"id":"b"}\n');
	await new Promise(r => setTimeout(r, 250));
	appendFileSync(file, '{"id":"c"}\n');
	await new Promise(r => setTimeout(r, 1200));
	stop();
	assert.ok(first > 0 && first < 1000, `first run after ${first} ms`);
	assert.equal(maxActive, 1, "never two at once");
	assert.ok(runs >= 2 && runs <= 3, `burst debounced, the later append still runs (${runs})`);
});

test("saveState with base merges by changed keys: a watch tick and a sweep running together keep both cursors", async () => {
	const { saveState } = await import("../plugins/foryou/proactive.ts");
	const d = mkdtempSync(join(tmpdir(), "fy-state-")), f = join(d, "state.json");
	writeFileSync(f, JSON.stringify({ a: "1", b: "1", gone: "x" }));
	const sweep = JSON.parse(readFileSync(f, "utf8")), sweepBase = { ...sweep };
	const watch = JSON.parse(readFileSync(f, "utf8")), watchBase = { ...watch };
	watch["docs-comments:kdocs"] = "c9"; saveState(f, watch, watchBase);
	sweep.a = "2"; delete sweep.gone; saveState(f, sweep, sweepBase);
	assert.deepEqual(JSON.parse(readFileSync(f, "utf8")), { a: "2", b: "1", "docs-comments:kdocs": "c9" });
	sweep.b = "3"; saveState(f, sweep, sweepBase);
	assert.equal(JSON.parse(readFileSync(f, "utf8"))["docs-comments:kdocs"], "c9", "later saves of the sweep still keep it");
	const src = readFileSync(new URL("../plugins/foryou/daemon.ts", import.meta.url), "utf8");
	assert.match(src, /watchDocs\(file, \(\) => \{ log\(`docs-comments: watch -> forward/);
	assert.match(src, /tick\(cfg, true, \[src\]\)/);
});

test("Docs comments 10-28: a later line with the same id (status change) wins; pinpoint-test lines are tests", async () => {
	const { adapters } = await import("../plugins/foryou/proactive-sources.ts");
	const d = mkdtempSync(join(tmpdir(), "fy-docs2-")), file = join(d, "comments.jsonl");
	writeFileSync(file, [
		{ id: "latency25734", author: "pinpoint-test", page: "/latency-test", text: "", status: "open", at: "2026-10-28T12:03:48.000Z" },
		{ id: "k1", author: "Oak", page: "/docs", text: "fix hero", status: "open", at: "2026-10-28T12:04:00.000Z" },
		{ id: "latency25734", author: "pinpoint-test", page: "/latency-test", text: "", status: "resolved", at: "2026-10-28T12:03:49.000Z" },
	].map(x => JSON.stringify(x)).join("\n"));
	const msgs = await adapters["docs-comments"].fetch({ kind: "docs-comments", id: "kdocs", name: "Docs comments", always: true, file });
	assert.deepEqual(msgs.map(m => [m.id, !!m.resolved, !!m.test, m.time]), [["k1", false, false, "2026-10-28T12:04:00.000Z"], ["latency25734", true, true, "2026-10-28T12:03:49.000Z"]]);
});

test("10-28 rows: a docs row clears when its comments resolve, and after 20 min at most; asks after 3 h", async () => {
	const { clearClosed, DO_MS, LIVE_MS } = await import("../plugins/foryou/live-strip.ts");
	const d = mkdtempSync(join(tmpdir(), "fy-live4-")), now = Date.now();
	addLive(d, { source: "Docs comments", sourceKey: "docs-comments:kdocs", why: "1 new", verb: "do", refs: ["mvs3p60hun5"] }, now);
	addLive(d, { source: "WeChat: K", sourceKey: "wechat:k", why: "ask" }, now);
	assert.equal(clearClosed("docs-comments:kdocs", id => id !== "mvs3p60hun5", d), 1, "resolved -> row gone");
	addLive(d, { source: "Docs comments", sourceKey: "docs-comments:kdocs", why: "1 new", verb: "do", refs: ["x"] }, now);
	assert.equal(readLive(d, now + DO_MS + 1).some(a => a.verb === "do"), false, "do row is only a notice: gone after 20 min");
	assert.equal(readLive(d, now + DO_MS + 1).length, 1);
	assert.equal(readLive(d, now + LIVE_MS + 1).length, 0);
});

test("10-28 12:13: docs comments forward only on a real change (id+status+note+text), not on file rewrite", async () => {
	const { commentPrint } = await import("../plugins/foryou/live-strip.ts");
	const a = { id: "mvs265i1w9j", text: "/docs: fix hero — note: x" };
	assert.equal(commentPrint(a), commentPrint({ ...a }), "same comment, same print");
	assert.notEqual(commentPrint(a), commentPrint({ ...a, text: a.text + " more" }), "note/text edit is new");
	assert.notEqual(commentPrint(a), commentPrint({ ...a, resolved: true }), "status change is new");
	const daemon = readFileSync(new URL("../plugins/foryou/daemon.ts", import.meta.url), "utf8");
	assert.match(daemon, /filter\(m => seen\[m\.id\] !== commentPrint\(m\) && !m\.resolved && !m\.test\)/);
	assert.match(daemon, /verb: "do" as const, refs: f\.ids/);
});

for (const [layout, viewport] of [["iPhone", { width: 402, height: 874 }], ["iPad", { width: 1180, height: 820 }], ["monitor", { width: 1920, height: 1080 }]]) {
	test(`phone (${layout}): an urgent live ask sorts first with a quiet 'urgent' word in the overdue colour, no chip`, async (t) => {
		const { chromium } = await import("playwright");
		const d = mkdtempSync(join(tmpdir(), "fy-lvu-")); mkdirSync(join(d, "memory")); writeFileSync(join(d, "inbox.jsonl"), "");
		addLive(d, { source: "WeChat: Noel", sourceKey: "wechat:k", why: "Noel asks for the CSV" });
		addLive(d, { source: "Feishu: G", sourceKey: "feishu:g", why: "G is blocked on the deck", urgent: true });
		addLive(d, { source: "WeChat: Parker", sourceKey: "wechat:a", why: "Parker asks about Friday" });
		const token = "u".repeat(32);
		const hub = await startRemoteHub({ token, port: 0, home: d, plugins: [forYouHub({ dir: d })] });
		const browser = await chromium.launch();
		t.after(async () => { await browser.close(); await hub.close(); });
		const base = `http://127.0.0.1:${hub.port}`, h = { authorization: `Bearer ${token}` };
		await fetch(`${base}/agent/pix-foryou`, { method: "PUT", headers: h, body: JSON.stringify({ name: "For you", named: true, cwd: d, busy: false, messages: [{ id: "m", role: "assistant", text: "Morning chat" }] }) });
		const page = await browser.newPage({ viewport, hasTouch: layout !== "monitor" });
		const errors = []; page.on("pageerror", e => errors.push(e.message));
		await page.addInitScript(() => { localStorage.pixRemoteSession = "pix-foryou"; localStorage.pixFyView = "chat"; });
		await page.goto(`${base}/#token=${token}`);
		const rows = page.locator("#liveStrip .lv");
		await rows.nth(2).waitFor();
		assert.match(await rows.first().locator("p").textContent(), /^G\s+G is blocked on the deck, urgent$/  /* the Mac line text (brook 11-09) */);
		assert.equal(await page.locator("#liveStrip .lv-urgent").count(), 1);
		const st = await rows.first().locator(".lv-urgent").evaluate(e => { const c = getComputedStyle(e); return { color: c.color, bg: c.backgroundColor, border: c.borderStyle }; });
		assert.match(st.color, /rgb\((194, 65, 12|240, 163, 94)\)/, "the 'you' colour, overdue only");
		assert.equal(st.bg, "rgba(0, 0, 0, 0)"); assert.equal(st.border, "none", "a word, not a chip");
		for (const r of await rows.all()) assert.ok((await r.boundingBox()).height < 60, "still one line");
		await page.screenshot({ path: `.shots/live-urgent-${layout}.png` });
		assert.deepEqual(errors, []);
	});
}

for (const [layout, viewport] of [["iPhone", { width: 402, height: 874 }], ["iPad", { width: 1180, height: 820 }], ["monitor", { width: 1920, height: 1080 }]]) {
	test(`phone (${layout}): a picked ask fills the input; edited text goes to For you as his instruction; no '↳' is a normal message`, async (t) => {
		const { chromium } = await import("playwright");
		const d = mkdtempSync(join(tmpdir(), "fy-pre-")); mkdirSync(join(d, "memory")); writeFileSync(join(d, "inbox.jsonl"), "");
		addLive(d, { source: "WeChat: Noel", sourceKey: "wechat:k", why: "Noel asks for the CSV" });
		const token = "p".repeat(32);
		const hub = await startRemoteHub({ token, port: 0, home: d, plugins: [forYouHub({ dir: d })] });
		const browser = await chromium.launch();
		t.after(async () => { await browser.close(); await hub.close(); });
		const base = `http://127.0.0.1:${hub.port}`, h = { authorization: `Bearer ${token}` };
		await fetch(`${base}/agent/pix-foryou`, { method: "PUT", headers: h, body: JSON.stringify({ name: "For you", named: true, cwd: d, busy: false, messages: [{ id: "m", role: "assistant", text: "Morning chat" }] }) });
		const page = await browser.newPage({ viewport, hasTouch: layout !== "monitor" });
		const errors = []; page.on("pageerror", e => errors.push(e.message));
		await page.addInitScript(() => { localStorage.pixRemoteSession = "pix-foryou"; localStorage.pixFyView = "chat"; });
		await page.goto(`${base}/#token=${token}`);
		const row = page.locator("#liveStrip .lv").first(); await row.waitFor();
		if (layout === "monitor") await row.hover();
		else await row.evaluate(el => { const T = x => [new Touch({ identifier: 1, target: el, clientX: x, clientY: 10 })]; el.dispatchEvent(new TouchEvent("touchstart", { bubbles: true, touches: T(300), changedTouches: T(300) })); el.dispatchEvent(new TouchEvent("touchend", { bubbles: true, touches: [], changedTouches: T(200) })); });
		await row.locator(".lv-reply").click();
		const input = page.locator("#input");
		assert.equal(await input.inputValue(), "↳ Reply: Noel: Noel asks for the CSV");
		await page.screenshot({ path: `.shots/prefill-${layout}.png` });
		await input.fill("↳ send the September CSV, say sorry for the delay");
		await page.locator("#form").evaluate(f => f.requestSubmit());
		await page.waitForFunction(() => document.getElementById("liveStrip").hidden);
		const q = await (await fetch(`${base}/agent/pix-foryou/next`, { headers: h })).json();
		assert.match(q.prompts.join("\n"), /Reply now\].*Noel asks for the CSV[\s\S]*brook's instruction: send the September CSV, say sorry for the delay/);
		assert.equal(await input.inputValue(), "");
		assert.deepEqual(errors, []);
	});
}

for (const [layout, viewport] of [["iPhone", { width: 402, height: 874 }], ["iPad", { width: 1180, height: 820 }], ["monitor", { width: 1920, height: 1080 }]]) {
	test(`phone (${layout}): long-press selects strip rows; the bar's Do puts all into the input; Drop asks first, then drops (logged, Undo brings them back)`, async (t) => {
		const { chromium } = await import("playwright");
		const d = mkdtempSync(join(tmpdir(), "fy-sel-")); mkdirSync(join(d, "memory")); writeFileSync(join(d, "inbox.jsonl"), "");
		addLive(d, { source: "WeChat: Noel", sourceKey: "wechat:k", why: "Noel asks for the CSV" });
		addLive(d, { source: "Feishu: G", sourceKey: "feishu:g", why: "G wants the deck" });
		addLive(d, { source: "WeChat: Parker", sourceKey: "wechat:a", why: "Parker asks about Friday" });
		const token = "s".repeat(32);
		const hub = await startRemoteHub({ token, port: 0, home: d, plugins: [forYouHub({ dir: d })] });
		registerHubPlugin("foryou", forYouHub({ dir: d }), forYouRelayAllowed);
		const browser = await chromium.launch();
		t.after(async () => { await browser.close(); await hub.close(); });
		const base = `http://127.0.0.1:${hub.port}`, h = { authorization: `Bearer ${token}` };
		await fetch(`${base}/agent/pix-foryou`, { method: "PUT", headers: h, body: JSON.stringify({ name: "For you", named: true, cwd: d, busy: false, messages: [{ id: "m", role: "assistant", text: "Morning chat" }] }) });
		const page = await browser.newPage({ viewport, hasTouch: layout !== "monitor" });
		const errors = []; page.on("pageerror", e => errors.push(e.message));
		await page.addInitScript(() => { localStorage.pixRemoteSession = "pix-foryou"; localStorage.pixFyView = "chat"; });
		await page.goto(`${base}/#token=${token}`);
		const rows = page.locator("#liveStrip .lv"); await rows.nth(2).waitFor();
		const longPress = async loc => { const b = await loc.locator("p").boundingBox(); await page.mouse.move(b.x + 20, b.y + b.height / 2); await page.mouse.down(); await page.waitForTimeout(600); await page.mouse.up(); };
		await longPress(rows.nth(0));
		assert.match(await page.locator(".lv-bar").textContent(), /1 selected.*Cancel.*Drop.*Do/);
		await rows.nth(1).locator("p").click();
		assert.match(await page.locator(".lv-bar span").first().textContent(), /2 selected/);
		await page.screenshot({ path: `.shots/select-${layout}.png` });
		await page.locator('[data-lv-bar="drop"]').click();
		assert.match(await page.locator(".lv-bar").textContent(), /Drop 2\?.*Cancel.*Drop/);
		await page.locator('[data-lv-bar="no"]').click();
		assert.equal(readLive(d).length, 3, "no drop without the confirm");
		await page.locator('[data-lv-bar="drop"]').click(); await page.locator('[data-lv-bar="yes"]').click();
		await page.waitForFunction(() => document.querySelectorAll("#liveStrip .lv").length === 1);
		await page.waitForFunction(() => document.querySelector("[data-lv-undo]"));
		assert.equal(readLive(d).length, 1); assert.match(readFileSync(join(d, "live-dropped.jsonl"), "utf8"), /G wants the deck/);
		await page.locator("[data-lv-undo]").click();
		await page.waitForFunction(() => document.querySelectorAll("#liveStrip .lv").length === 3);
		await longPress(rows.nth(0)); await rows.nth(1).locator("p").click();
		await page.locator('[data-lv-bar="do"]').click();
		assert.equal((await page.locator("#input").inputValue()).split("\n").length, 2, "one ↳ line per selected ask");
		assert.match(await page.locator("#input").inputValue(), /^↳ Reply: .*\n↳ Reply: /);
		assert.deepEqual(errors, []);
	});
}

test("relay allows the phone's drop/restore routes for live asks and cards", () => {
	registerHubPlugin("foryou", forYouHub({ dir: mkdtempSync(join(tmpdir(), "fy-ra-")) }), forYouRelayAllowed);
	for (const p of ["/api/foryou/live/abc/drop", "/api/foryou/live/abc/restore", "/api/foryou/abc/restore", "/api/foryou/abc/dismiss"]) assert.ok(relayAllowed(p, "POST"), p);
	assert.equal(relayAllowed("/api/foryou/live/abc/drop", "GET"), false);
});

for (const [layout, viewport] of [["iPhone", { width: 402, height: 874 }], ["iPad", { width: 1180, height: 820 }], ["monitor", { width: 1920, height: 1080 }]]) {
	test(`phone (${layout}) with a hardware keyboard: the strip takes the Mac keys (⌘⇧Y in, ↑↓ move, Space mark, d asks y/n, u undo, Enter prefills the marked)`, async (t) => {
		const { chromium } = await import("playwright");
		const d = mkdtempSync(join(tmpdir(), "fy-key-")); mkdirSync(join(d, "memory")); writeFileSync(join(d, "inbox.jsonl"), "");
		addLive(d, { source: "WeChat: Noel", sourceKey: "wechat:k", why: "Noel asks for the CSV" });
		addLive(d, { source: "Feishu: G", sourceKey: "feishu:g", why: "G wants the deck" });
		addLive(d, { source: "WeChat: Parker", sourceKey: "wechat:a", why: "Parker asks about Friday" });
		const token = "k".repeat(32);
		const hub = await startRemoteHub({ token, port: 0, home: d, plugins: [forYouHub({ dir: d })] });
		registerHubPlugin("foryou", forYouHub({ dir: d }), forYouRelayAllowed);
		const browser = await chromium.launch();
		t.after(async () => { await browser.close(); await hub.close(); });
		const base = `http://127.0.0.1:${hub.port}`, h = { authorization: `Bearer ${token}` };
		await fetch(`${base}/agent/pix-foryou`, { method: "PUT", headers: h, body: JSON.stringify({ name: "For you", named: true, cwd: d, busy: false, messages: [{ id: "m", role: "assistant", text: "Morning chat" }] }) });
		const page = await browser.newPage({ viewport, hasTouch: layout !== "monitor" });
		const errors = []; page.on("pageerror", e => errors.push(e.message));
		await page.addInitScript(() => { localStorage.pixRemoteSession = "pix-foryou"; localStorage.pixFyView = "chat"; });
		await page.goto(`${base}/#token=${token}`);
		await page.locator("#liveStrip .lv").nth(2).waitFor();
		await page.locator("#input").focus();
		const cur = () => page.locator("#liveStrip .lv-cur b").textContent(), bar = () => page.locator(".lv-bar span").first().textContent();
		await page.keyboard.press("Meta+Shift+Y"); assert.ok(await cur(), "⌘⇧Y enters the strip");
		const first = await cur();
		await page.keyboard.press("ArrowDown"); assert.notEqual(await cur(), first, "↓ moves");
		await page.keyboard.press("ArrowUp"); assert.equal(await cur(), first, "↑ moves back");
		await page.keyboard.press(" "); await page.keyboard.press("ArrowDown"); await page.keyboard.press(" ");
		assert.match(await bar(), /2 selected/, "Space marks");
		await page.screenshot({ path: `.shots/strip-keys-${layout}.png` });
		assert.equal(await page.locator("#input").inputValue(), "", "keys never type into the input");
		await page.keyboard.press("d"); assert.match(await bar(), /Drop 2\?/);
		await page.keyboard.press("n"); assert.equal(readLive(d).length, 3, "anything but y keeps them"); assert.match(await bar(), /2 selected/);
		await page.keyboard.press("Backspace"); await page.keyboard.press("y");
		await page.waitForFunction(() => document.querySelectorAll("#liveStrip .lv").length === 1);
		assert.equal(readLive(d).length, 1, "y drops");
		await page.waitForFunction(() => document.querySelector("[data-lv-undo]"));
		await page.keyboard.press("u");
		await page.waitForFunction(() => document.querySelectorAll("#liveStrip .lv").length === 3);
		await page.keyboard.press(" "); await page.keyboard.press("ArrowDown"); await page.keyboard.press(" "); await page.keyboard.press("Enter");
		const v = await page.locator("#input").inputValue();
		assert.match(v, /^↳ Reply: .*\n↳ Reply: [^\n]*$/, "Enter puts the marked into the input, one ↳ line each");
		assert.equal(await page.evaluate(() => document.activeElement.id), "input");
		await page.locator("#input").fill(""); await page.keyboard.press("Meta+Shift+Y"); await page.keyboard.press("Escape");
		assert.equal(await page.locator("#liveStrip .lv-cur").count(), 0, "Esc leaves the strip");
		assert.equal(readLive(d).length, 3, "Enter only prefills; nothing sent yet");
		assert.deepEqual(errors, []);
	});
}

for (const [layout, viewport] of [["iPhone", { width: 402, height: 874 }], ["iPad", { width: 1180, height: 820 }], ["monitor", { width: 1920, height: 1080 }]]) {
	test(`phone (${layout}) feed with a hardware keyboard: feed cards take the same keys (⌘⇧Y in, Space mark, Enter prefills one ↳ line each, d asks y/n then drops, u undo)`, async (t) => {
		const { chromium } = await import("playwright");
		const d = mkdtempSync(join(tmpdir(), "fy-feedkey-")); mkdirSync(join(d, "memory"));
		const card = (id, title, mins) => JSON.stringify({ id, at: new Date(Date.now() - mins * 60e3).toISOString(), source: "WeChat: Noel", sourceKey: "wechat:" + id, title, why: "w", action: "a", refs: [], howToRead: "x", status: "pending" });
		writeFileSync(join(d, "inbox.jsonl"), [card("c1", "Send Noel the CSV", 1), card("c2", "Review the deck", 2), card("c3", "Book Friday room", 3)].join("\n") + "\n");
		const token = "f".repeat(32);
		const hub = await startRemoteHub({ token, port: 0, home: d, plugins: [forYouHub({ dir: d })] });
		registerHubPlugin("foryou", forYouHub({ dir: d }), forYouRelayAllowed);
		const browser = await chromium.launch();
		t.after(async () => { await browser.close(); await hub.close(); });
		const base = `http://127.0.0.1:${hub.port}`, h = { authorization: `Bearer ${token}` };
		await fetch(`${base}/agent/pix-foryou`, { method: "PUT", headers: h, body: JSON.stringify({ name: "For you", named: true, cwd: d, busy: false, messages: [] }) });
		const page = await browser.newPage({ viewport, hasTouch: layout !== "monitor" });
		const errors = []; page.on("pageerror", e => errors.push(e.message));
		await page.addInitScript(() => { localStorage.pixRemoteSession = "pix-foryou"; localStorage.pixFyView = "feed"; });
		await page.goto(`${base}/#token=${token}`);
		await page.locator('#messages [data-fy="c3"]').waitFor({ timeout: 12000 });
		await page.locator("#input").focus();
		const curId = () => page.evaluate(() => document.querySelector("[data-fy].lv-cur")?.dataset.fy);
		const open = async () => { const r = await (await fetch(`${base}/api/foryou`, { headers: h })).json(); return (r.pending || []).map(i => i.id).sort(); };
		await page.keyboard.press("Meta+Shift+Y"); assert.equal(await curId(), "c1", "⌘⇧Y selects the first card");
		await page.keyboard.press(" "); await page.keyboard.press("ArrowDown"); assert.equal(await curId(), "c2"); await page.keyboard.press(" ");
		assert.match(await page.locator("#lvFeedBar .lv-bar span").first().textContent(), /2 selected/);
		assert.equal(await page.locator("[data-fy].lv-on").count(), 2, "marked cards show ✓");
		await page.screenshot({ path: `.shots/feed-keys-${layout}.png` });
		await page.keyboard.press("d"); assert.match(await page.locator("#lvFeedBar .lv-bar").textContent(), /Drop 2\?/);
		assert.ok(await page.locator("#lvFeedBar .lv-bar").isVisible(), "the y/n question is on screen in the feed too");
		await page.screenshot({ path: `.shots/feed-confirm-${layout}.png` });
		await page.keyboard.press("Escape"); assert.deepEqual(await open(), ["c1", "c2", "c3"], "no drop without y");
		await page.keyboard.press("Backspace"); await page.keyboard.press("y");
		await page.waitForFunction(() => !document.querySelector('#messages [data-fy="c1"]') && !document.querySelector('#messages [data-fy="c2"]'));
		await page.waitForFunction(() => document.querySelector("#lvFeedBar [data-lv-undo]"));
		assert.deepEqual(await open(), ["c3"], "dropped (dismissed in the append-only inbox)");
		assert.match(readFileSync(join(d, "inbox.jsonl"), "utf8"), /"id":"c1","status":"dismissed"/, "logged, not erased");
		await page.keyboard.press("u");
		await page.waitForFunction(() => document.querySelector('#messages [data-fy="c1"]'));
		assert.deepEqual(await open(), ["c1", "c2", "c3"], "u brings them back");
		await page.keyboard.press(" "); await page.keyboard.press("ArrowDown"); await page.keyboard.press(" "); await page.keyboard.press("Enter");
		assert.equal(await page.locator("#input").inputValue(), "↳ Do it: Send Noel the CSV\n↳ Do it: Review the deck");
		const calls = [];
		await page.route("**/api/foryou/**", route => { const u = new URL(route.request().url()).pathname; if (route.request().method() === "POST") { calls.push([u, route.request().postData()]); return route.fulfill({ status: 200, contentType: "application/json", body: '{"ok":true}' }); } return route.continue(); });
		await page.locator("#input").fill("↳ Do it: Send Noel the CSV\n↳ Do it: Review the deck\nboth by Friday");
		await page.evaluate(() => document.getElementById("form").requestSubmit());
		await page.waitForFunction(() => /sent to For you/.test(document.querySelector("#composerStatus")?.textContent || ""));
		assert.deepEqual(calls.map(c => c[0]), ["/api/foryou/batch"], "one request for all, not one per card");
		assert.deepEqual(JSON.parse(calls[0][1]), { items: [{ id: "c1", kind: "card" }, { id: "c2", kind: "card" }], text: "both by Friday" });
		assert.deepEqual(errors, []);
	});
}

test("batch (brook 11-03): several selected cards and asks answered at once reach For you as ONE message with every id and his instruction once", async (t) => {
	const d = mkdtempSync(join(tmpdir(), "fy-batch-")); mkdirSync(join(d, "memory"));
	const card = (id, title) => JSON.stringify({ id, at: new Date().toISOString(), source: "WeChat: Noel", sourceKey: "wechat:" + id, title, why: "w", action: "a", refs: [], howToRead: "x", status: "pending" });
	writeFileSync(join(d, "inbox.jsonl"), [card("c1", "Send Noel the CSV"), card("c2", "Review the deck")].join("\n") + "\n");
	const a = addLive(d, { source: "Feishu: G", sourceKey: "feishu:g", why: "G wants the deck" });
	const sent = [];
	const token = "b".repeat(32);
	const hub = await startRemoteHub({ token, port: 0, home: d, plugins: [forYouHub({ dir: d, start: async text => { sent.push(text); } })] });
	t.after(() => hub.close());
	const post = (items, text) => fetch(`http://127.0.0.1:${hub.port}/api/foryou/batch`, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify({ items, text }) });
	const r = await post([{ id: "c1", kind: "card" }, { id: "c2", kind: "card" }, { id: a.id, kind: "live" }], "wait until Friday");
	assert.equal(r.status, 200);
	assert.equal(sent.length, 1, "one message, not one per card");
	assert.match(sent[0], /brook selected 3 and answered them together\] loop c1, loop c2, live ask feishu:g/);
	assert.equal(sent[0].match(/wait until Friday/g).length, 1, "his instruction once");
	assert.deepEqual(readLive(d), [], "the ask left the strip");
	assert.equal((await post([{ id: "c1", kind: "card" }])).status, 200); assert.equal(sent.length, 1, "already answered: nothing sent twice");
	registerHubPlugin("foryou", forYouHub({ dir: d }), forYouRelayAllowed);
	assert.ok(forYouRelayAllowed("/api/foryou/batch", "POST") && relayAllowed("/api/foryou/batch", "POST"));
});
