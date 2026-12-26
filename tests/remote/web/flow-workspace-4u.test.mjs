// @area ui-phone @speed pr
// @passes-on-base 12-26 phone sheet (phi #371): only the tap that closes the inspector moved up; it works on the side panel and on the sheet
// @passes-on-base brook 12-03 strip wording update (waits drop the quoted message, Mac row = phone strip); the failing-first check is tests/core/flow-mac-phone-strip.test.mjs
// brook 11-25 (docs/workspace.md): "Inspector: Helpers and Cron jobs of the focused session. Toggle with ⌘⇧I (the only new
// shortcut). iPhone: swipe in from the right edge, swipe right to close." (brook 12-08: a left swipe anywhere on the chat.) "Tap a helper: a chat tab opens with that helper's
// conversation." "Tap a cron job: a terminal tab opens with its log, following the output while it runs." "Opening something
// already open focuses its tab; no duplicates. The tab bar shows only when more than one tab is open; the session's chat is
// always the first tab." "The strip above the input box shrinks to one plain line ... (no dots or decorative glyphs)."
// brook: "no ai slop like dot". One case per layout: iPhone 402, iPad 1180, monitor 1920.
import test from "node:test";
import assert from "node:assert/strict";
import { launch, settle, startFakeHub, STATE } from "../../helpers/ui-net.mjs";

const { remoteAppHtml } = await import("../../../plugins/remote/web/build.ts");
const LAYOUTS = { iphone: { width: 402, height: 874, mobile: true }, ipad: { width: 1180, height: 820, mobile: true }, monitor: { width: 1920, height: 1080, mobile: false } };
const now = Date.parse(STATE.now);

async function rig(t) {
	const hub = await startFakeHub(remoteAppHtml), w = hub.state.details.work;
	w.helpers = [{ id: "run-a", agent: "worker", task: "split css into features", line: "worker  split css into features  1m35s  opus", running: true, startedAt: now - 95_000 },
		{ id: "run-b", agent: "scout", task: "map the hub", line: "scout  map the hub  done", running: false }];
	w.jobList = [{ id: "1", command: "npm test", label: "npm", state: "running", started: now - 61_000, last: "ok 40 - hub" }, { id: "2", command: "ls -la", label: "ls", state: "failed", exit: 2, started: now - 300_000 }];
	let log = "ok 1\nok 2\n";
	hub.extra = { "/api/sessions/work/helper/run-a": () => ({ id: "run-a", agent: "worker", task: "split css", running: true, messages: [{ id: "h1", role: "user", text: "Split the CSS", html: "<p>Split the CSS</p>", timestamp: 1 }, { id: "h2", role: "assistant", text: "Done splitting", html: "<p>Done splitting</p>", timestamp: 2 }] }),
		"/api/sessions/work/helper/run-b": () => ({ id: "run-b", agent: "scout", running: false, messages: [], missing: true }),
		"/api/sessions/work/job/1": q => { const from = Number(q.get("from") ?? -1); const r = from >= 0 ? { text: log.slice(from), next: log.length, reset: false } : { text: log, next: log.length, reset: true }; return { id: "1", command: "npm test", state: "running", ...r }; } };
	const browser = await launch();
	t.after(async () => { await browser.close(); await hub.close(); });
	return { hub, browser, append: s => { log += s; } };
}

async function openAt(browser, hub, vp, storage = {}) {
	const v = LAYOUTS[vp];
	const ctx = await browser.newContext({ viewport: { width: v.width, height: v.height }, hasTouch: v.mobile, reducedMotion: "reduce", colorScheme: "light", locale: "en-US" });
	const page = await ctx.newPage(), errors = [];
	page.on("pageerror", e => errors.push(e.message));
	await page.clock.setFixedTime(new Date(STATE.now));
	await page.addInitScript(s => { localStorage.phiRemoteSession = "work"; for (const [k, v] of Object.entries(s)) localStorage[k] = v; }, storage);
	await page.goto(`${hub.base}/#token=${"t".repeat(32)}`);
	await settle(page);
	return { page, errors, ctx };
}

for (const vp of Object.keys(LAYOUTS)) test(`workspace inspector (${vp} ${LAYOUTS[vp].width}): helpers and cron jobs, ⌘⇧I, plain rows`, async t => {
	const { hub, browser } = await rig(t);
	const { page, errors } = await openAt(browser, hub, vp);
	assert.equal(await page.isVisible("#inspector"), vp !== "iphone", "brook 12-08: open by default where it docks (wide), hidden on iPhone");
	if (vp === "iphone") {
		// A left swipe opens (brook 12-08: from anywhere on the chat, with drag-follow); a swipe right on it closes.
		const swipe = (x0, x1) => page.evaluate(([x0, x1]) => { const el = document.elementFromPoint(x0, 400) || document.body, T = x => new Touch({ identifier: 1, target: el, clientX: x, clientY: 400 }), fire = (type, x, on) => el.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true, touches: on ? [T(x)] : [], changedTouches: [T(x)] }));
			fire("touchstart", x0, true); fire("touchmove", (x0 + x1) / 2, true); fire("touchmove", x1, true); fire("touchend", x1, false); }, [x0, x1]);
		await swipe(398, 250); await settle(page, 200);
		assert.equal(await page.isVisible("#inspector"), true, "edge swipe opens");
		await swipe(200, 380); await settle(page, 200);
		assert.equal(await page.isVisible("#inspector"), false, "swipe right closes");
		await swipe(398, 250); await settle(page, 200);
	}
	assert.equal(await page.isVisible("#inspector"), true);
	const text = await page.textContent("#inspector");
	assert.match(text, /Helpers/); assert.match(text, /Cron jobs/);
	assert.match(text, /worker/); assert.match(text, /split css into features/); assert.match(text, /scout/);
	assert.match(text, /npm test/); assert.match(text, /running 1m/); assert.match(text, /ok 40 - hub/); assert.doesNotMatch(text, /exit 2|ls -la/, "finished jobs are hidden by default");
	assert.doesNotMatch(await page.innerText("#inspector"), /[•●◉⠋✓✗■]/, "plain text rows: no dots, spinners or glyphs (visible text; the Mac helper rows hide when the hub sent its own)");
	const box = await page.locator("#inspector").boundingBox();
	assert.ok(Math.abs(box.x + box.width - LAYOUTS[vp].width) <= 1, "on the right edge");
	if (vp !== "iphone") {
		const main = await page.locator("main.main").boundingBox();
		assert.ok(main.x + main.width <= box.x + 1, "docked: the chat sits beside it, not under it");
		await page.keyboard.press("Meta+Shift+I"); await settle(page, 200);
		assert.equal(await page.isVisible("#inspector"), false, "⌘⇧I closes");
		assert.equal(await page.evaluate(() => document.body.classList.contains("files-open")), false, "Files unchanged by ⌘⇧I");
	} else {
		await page.mouse.click(60, 120); await settle(page, 200);
		assert.equal(await page.isVisible("#inspector"), false, "tap outside closes");
	}
	assert.deepEqual(errors, []);
});

const openInspector = async (page, vp) => { await page.evaluate(() => ws.toggleInspector(true)); await settle(page, 150); };

for (const vp of Object.keys(LAYOUTS)) test(`workspace tabs (${vp} ${LAYOUTS[vp].width}): helper chat tab, no duplicates, chat first, bar only with 2+ tabs`, async t => {
	const { hub, browser } = await rig(t);
	const { page, errors, ctx } = await openAt(browser, hub, vp);
	assert.equal(await page.isVisible("#wsTabs"), false, "one tab: no tab bar");
	await openInspector(page, vp);
	await page.click('[data-insp-helper="run-a"]'); await settle(page, 300);
	assert.equal(await page.isVisible("#wsTabs"), true);
	assert.deepEqual(await page.$$eval("#wsTabs .ws-t", els => els.map(e => e.textContent)), ["Chat", "worker"], "the chat is always first");
	assert.match(await page.textContent("#wsPane"), /Split the CSS[\s\S]*Done splitting/, "the helper's conversation, by the chat renderer");
	assert.ok(await page.locator("#wsPane .msg.user").count() >= 1);
	assert.equal(await page.isVisible("#input"), false, "read-only: no input box");
	if (vp === "iphone") assert.equal(await page.isVisible("#inspector"), false, "iPhone: opening a tab closes the inspector");
	await openInspector(page, vp);
	await page.click('[data-insp-helper="run-a"]'); await settle(page, 200);
	assert.equal(await page.locator("#wsTabs .ws-tab").count(), 2, "reopen focuses the open tab, no duplicate");
	await openInspector(page, vp);
	await page.click('[data-insp-helper="run-b"]'); await settle(page, 300);
	assert.match(await page.textContent("#wsPane"), /No transcript/);
	await page.click('#wsTabs [data-ws-tab="chat"]'); await settle(page, 200);
	assert.equal(await page.isVisible("#chat"), true); assert.equal(await page.isVisible("#input"), true);
	// Per device: a reload keeps the tabs.
	await page.reload(); await settle(page);
	assert.equal(await page.locator("#wsTabs .ws-tab").count(), 3);
	await page.click('#wsTabs [data-ws-close="helper:run-b"]'); await page.click('#wsTabs [data-ws-close="helper:run-a"]'); await settle(page, 200);
	assert.equal(await page.isVisible("#wsTabs"), false, "back to one tab: no bar");
	assert.deepEqual(errors, []); await ctx.close();
});

for (const vp of Object.keys(LAYOUTS)) test(`workspace job tab (${vp} ${LAYOUTS[vp].width}): terminal log follows while it runs`, async t => {
	const { hub, browser, append } = await rig(t);
	const { page, errors, ctx } = await openAt(browser, hub, vp);
	await openInspector(page, vp);
	await page.click('[data-insp-job="1"]'); await settle(page, 300);
	assert.equal(await page.textContent("#wsPane pre.ws-term"), "ok 1\nok 2\n");
	assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector(".ws-term")).fontFamily.includes("monospace")), true, "monospace");
	assert.match(await page.textContent("#wsPane .ws-head"), /npm test\s+running/);
	append("ok 3\n");
	await page.waitForFunction(() => /ok 3/.test(document.querySelector(".ws-term")?.textContent), null, { timeout: 4000 });
	const from = hub.calls.filter(c => c.path === "/api/sessions/work/job/1").length;
	assert.ok(from >= 2, "polled by offset");
	assert.deepEqual(errors, []); await ctx.close();
});

// brook 11-26 (iPad, 4u): "these moved to the inspector; I don't need them here; or at most one short line like: 3 helpers
// 1 cron 3 4u. That's enough." "no '·' dots or other separators. Match the footer's style." One line of counts, footer font;
// each count opens the inspector; the todo bar, 4u strip and the jobs status row are gone from above the input.
for (const vp of Object.keys(LAYOUTS)) test(`workspace counts line (${vp} ${LAYOUTS[vp].width}): one footer-style line of counts; each opens the inspector`, async t => {
	const { hub, browser } = await rig(t);
	hub.state.details.work.screen.push({ kind: "status", status: { text: "1 background job running until 7h57m", kind: "jobs", spin: false } });
	const { page, errors, ctx } = await openAt(browser, hub, vp);
	assert.deepEqual(await page.$$eval("#wsStrip button", b => b.map(x => x.textContent)), ["1 helper", "1 job", "4u 2", "1/3 todo"], "brook 12-03: the 4u count in every session");
	assert.doesNotMatch(await page.textContent("#wsStrip"), /[·•●|,]/, "no dots or separators");
	const font = await page.evaluate(() => [getComputedStyle(document.getElementById("wsStrip")).fontFamily, getComputedStyle(document.getElementById("piFooter")).fontFamily, getComputedStyle(document.getElementById("wsStrip")).color, getComputedStyle(document.getElementById("piFooter")).color]);
	assert.equal(font[0], font[1], "footer font"); assert.equal(font[2], font[3], "footer colour");
	for (const sel of ["#helpers", "#todoBar", "#phoneWaits .sr-t:not(:empty)"]) {
		const above = await page.evaluate(s => { const e = document.querySelector(s); return !!e && !!e.closest("form") && e.getBoundingClientRect().height > 0; }, sel);
		assert.equal(above, false, `${sel} is not above the input`);
	}
	assert.doesNotMatch(await page.textContent("form.composer"), /until 7h57m/, "no duplicate jobs line");
	const box = await page.locator("#wsStrip").boundingBox(), input = await page.locator("form.composer .box").boundingBox();
	assert.ok(box.height <= 30 && box.y + box.height <= input.y, "one line, above the input box");
	await page.click('#wsStrip [data-insp-go="todo"]'); await settle(page, 200);
	assert.equal(await page.isVisible("#inspector"), true);
	assert.match(await page.textContent("#inspector"), /Todo[\s\S]*Cut the CSS/, "the todo detail is in the inspector");
	if (vp === "iphone") { await page.mouse.click(60, 120); await settle(page, 200); } else { await page.keyboard.press("Meta+Shift+I"); await settle(page, 200); }
	await page.click('#wsStrip [data-insp-go="jobs"]'); await settle(page, 200);
	assert.equal(await page.isVisible("#inspector"), true);
	// Nothing to count: no line.
	const w = hub.state.details.work; w.helpers = []; w.jobList = []; hub.state.foryou = { pending: [], handled: [], watching: 0 }; w.screen = w.screen.filter(r => r.kind !== "todo" && r.kind !== "subagents");
	await page.evaluate(() => { forYou = { pending: [], handled: [], watching: 0 }; current.helpers = []; current.jobList = []; current.screen = current.screen.filter(r => r.kind !== "todo" && r.kind !== "subagents"); renderModel(); });
	assert.equal(await page.isVisible("#wsStrip"), false, "hidden when all counts are zero");
	assert.deepEqual(errors, []); await ctx.close();
});

// Seen in the Simulator 11-25: a busy session repaints every 1.5 s, and each repaint restarted the open tab's load (a new
// request, the pane back to "Loading…"), so a slow helper transcript barely showed. A repaint of the same tab leaves its load alone.
test("workspace: snapshot repaints do not refetch or blank the open helper tab", async t => {
	const { hub, browser } = await rig(t);
	const slow = hub.extra["/api/sessions/work/helper/run-a"];
	hub.extra["/api/sessions/work/helper/run-a"] = q => new Promise(r => setTimeout(() => r(slow(q)), 900));
	const { page, errors, ctx } = await openAt(browser, hub, "ipad", { phiWs: JSON.stringify({ tabs: { work: [{ kind: "helper", id: "run-a", title: "worker" }] }, focus: { work: "helper:run-a" }, insp: false }) });
	await page.waitForFunction(() => /Done splitting/.test(document.getElementById("wsPane").textContent), null, { timeout: 5000 });
	const before = hub.calls.filter(c => c.path === "/api/sessions/work/helper/run-a").length;
	await page.evaluate(() => { window.rp = setInterval(() => wsPaint(), 100); });
	await page.waitForTimeout(1500);
	assert.match(await page.textContent("#wsPane"), /Done splitting/, "never back to Loading");
	await page.evaluate(() => clearInterval(window.rp));
	const after = hub.calls.filter(c => c.path === "/api/sessions/work/helper/run-a").length;
	assert.ok(after - before <= 1, `repaints started ${after - before} fetches`);
	assert.deepEqual(errors, []); await ctx.close();
});

// brook 12-03: "The working spinner line keeps Pi's original style: only Pi's own working text such as 'Thinking…'.
// Move all the waiting/background info out of the spinner into the single strip under the messages ... one strip like
// '1 helper  waiting on 4u  check 14:36  13 4u'. No duplicates." "The 4u count shows in that strip in every session."
// "no '·' ... no commas either: spaces only." One case per layout.
for (const vp of Object.keys(LAYOUTS)) test(`strip holds helpers, waits, next check and the 4u count; spinner only Pi's text (${vp} ${LAYOUTS[vp].width})`, async t => {
	const { hub, browser } = await rig(t);
	const w = hub.state.details.work;
	w.busy = true;
	w.screen = w.screen.filter(r => r.kind !== "status" && r.kind !== "working");
	w.screen.push({ kind: "status", status: { text: "Waiting on 4u, 1 agent running, check 14:36", kind: "wait", spin: true } }, { kind: "working", working: { text: "Thinking...", place: {} } });
	hub.state.foryou = { pending: Array.from({ length: 13 }, (_, i) => ({ id: "f" + i, text: "item " + i, status: "pending" })), handled: [], watching: 0 };
	const { page, errors, ctx } = await openAt(browser, hub, vp);
	const parts = await page.$$eval("#wsStrip button", b => b.map(x => x.textContent));
	assert.deepEqual(parts, ["1 helper", "waiting on 4u", "check 14:36", "1 job", "4u 13", "1/3 todo"]);
	assert.doesNotMatch(await page.textContent("#wsStrip"), /[·,]/, "spaces only, no dots or commas");
	const spin = await page.evaluate(() => document.getElementById("thinking")?.textContent || "");
	assert.doesNotMatch(spin, /Waiting|agent|helper|check \d/, "the spinner holds no waits, helper counts or checks");
	assert.doesNotMatch(await page.evaluate(() => [...document.querySelectorAll("form.composer *")].filter(e => e.id !== "wsStrip" && !e.closest("#wsStrip") && e.getBoundingClientRect().height > 0 && e.children.length === 0).map(e => e.textContent).join("\n")), /Waiting on|check 14:36/, "said once: only in the strip");
	if (vp === "ipad") await page.screenshot({ path: ".shots/strip-ipad.png" }).catch(() => {});
	assert.deepEqual(errors, []); await ctx.close();
});

// brook 12-03 (iPad): "a separate line 'no question is waiting' above the strip: remove it; a waiting question shows in
// the strip like everything else ('1 question'), nothing when there is none. The wait: just 'waiting on learn'."
for (const vp of Object.keys(LAYOUTS)) test(`a waiting question is '1 question' in the strip; the wait never quotes the message (${vp} ${LAYOUTS[vp].width})`, async t => {
	const { hub, browser } = await rig(t);
	const w = hub.state.details.work;
	w.screen = w.screen.filter(r => r.kind !== "status");
	w.screen.push({ kind: "status", status: { text: "Waiting on learn, check 14:36", kind: "wait", spin: true } });
	w.question = { id: "q1", title: "Pick one", options: ["a", "b"] };
	const { page, errors, ctx } = await openAt(browser, hub, vp);
	const parts = await page.$$eval("#wsStrip button", b => b.map(x => x.textContent));
	assert.ok(parts.includes("1 question") && parts.includes("waiting on learn"), JSON.stringify(parts));
	assert.doesNotMatch(await page.evaluate(() => document.body.innerText), /no question is waiting/i);
	assert.deepEqual(errors, []); await ctx.close();
});
