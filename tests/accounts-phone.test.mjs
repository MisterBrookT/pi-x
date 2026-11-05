// Accounts on the phone (Kaji's numbers): binding-window % left and reset, the account each session runs on,
// moving a session (next request only), auto = most room for a new session. No tokens ever reach the page.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";
const jiti = createJiti(import.meta.url);
const home = mkdtempSync(join(tmpdir(), "pix-acct-")), helm = join(home, "helm");
process.env.PIX_HOME = home; process.env.PIX_HELM_SESSIONS = helm; delete process.env.PIX_CLAUDE_ROUTE;
mkdirSync(helm); writeFileSync(join(home,"auth.json"), "{}");
const prof = join(home, "claude-mb"); mkdirSync(prof); writeFileSync(join(prof, ".claude.json"), JSON.stringify({ oauthAccount: { accountUuid: "test" } }));
writeFileSync(join(home, "accounts.json"), JSON.stringify({ accounts: [{ id: "mbench", label: "mbench", configDir: prof }, { id: "own", label: "brook" }, {id:"apple",label:"apple",provider:"codex",dir:home}, {id:"crew",label:"crew",provider:"codex",dir:home}, {id:"retired",label:"retired",disabled:true}] }));
writeFileSync(join(home,"accounts-health.json"),JSON.stringify({own:{status:429,reason:"quota",at:Date.now()}}));
const now = Date.now(), soon = new Date(now + 3 * 3600_000).toISOString();
writeFileSync(join(home, "accounts-usage.json"), JSON.stringify({ own: { left: 30, resetsAt: soon, checkedAt: now }, mbench: { left: 80, checkedAt: now }, apple: {left:99,checkedAt:now,resetsAt:soon}, crew:{left:90,checkedAt:now}, _active: { id: "own" } }));
writeFileSync(join(helm, "claude-limits-cache.json"), JSON.stringify({ five_hour_used_percent: 70, five_hour_resets_at: soon, seven_day_used_percent: 20 }));
writeFileSync(join(helm, "codex-limits-cache.json"), JSON.stringify({ seven_day_used_percent: 1, seven_day_resets_at: Math.round(now / 1000) + 86400 }));
const k = await jiti.import("../plugins/pix-anthropic/accountkit.ts");
const { accountRows, accountsHub, accountsRelayAllowed } = await jiti.import("../plugins/pix-anthropic/accounts-hub.ts");
const { relayAllowed } = await jiti.import("../plugins/remote/remote-relay-agent.ts");
const { registerHubPlugin } = await jiti.import("../plugins/core/hub-plugin.ts");

test("auto: a new session starts on the account with the most room, keeps it; sessions spread instead of all on one", () => {
	assert.equal(k.plan(now, "s-new")[0].id, "mbench", "80% beats 30% for a new session");
	k.recordUsage("mbench", { left: 40 }); k.recordUsage("own", { left: 45 });
	assert.equal(k.plan(now, "s-new")[0].id, "mbench", "same band: stays (warm cache)");
	assert.equal(k.plan(now, "s-two")[0].id, "own", "another new session goes to the one with most room now");
	assert.equal(k.plan(now)[0].id, "own", "no session id: shared current account as before");
});

test("moving a session pins it there first, others stay as quota fallback; auto clears it; a global pin still wins", () => {
	k.setSessionAccount("s-new", { pin: "own", active: "own" });
	assert.deepEqual(k.plan(now, "s-new").map(a => a.id), ["own", "mbench"]);
	assert.deepEqual(k.sessionAccount("s-new"), { id: "own", pinned: true });
	k.setSessionAccount("s-new", { pin: undefined });
	assert.equal(k.sessionAccount("s-new").pinned, false);
	process.env.PIX_CLAUDE_ROUTE = "mbench";
	assert.deepEqual(k.plan(now, "s-new").map(a => a.id), ["mbench"]);
	delete process.env.PIX_CLAUDE_ROUTE;
});

test("rows: Kaji's meaning (tighter window, its reset), Codex shown but not switchable, no secrets", () => {
	k.recordUsage("own", { left: 30, resetsAt: soon, coolUntil:now+3600000 });
	const rows = accountRows(now);
	const own = rows.find(r => r.id === "own"), cx = rows.find(r => r.id === "apple");
	assert.equal(own.left, 30); assert.equal(own.resetsAt, soon); assert.equal(own.window, "5h");
	assert.equal(own.canSwitch, true); assert.equal(own.lastResponse.status,429); assert.equal(own.resting,true); assert.equal(own.retryEligible,false); assert.ok(own.observedAt>=now);
	assert.equal(cx.left, 99); assert.ok(rows.some(r=>r.id==="crew")); assert.ok(!rows.some(r=>r.id==="retired")); assert.equal(cx.canSwitch, false);
	assert.doesNotMatch(JSON.stringify(rows), /token|secret|configDir|credential|claude-mb/i);
});

test("hub: GET /api/accounts, POST a session's account (unknown refused), session rows carry the account; relay allows both", async () => {
	const calls = [];
	const inst = accountsHub()({ refreshSession: id => calls.push(id) });
	const list = await inst.route("GET", "/api/accounts", async () => ({}));
	assert.equal(list.status, 200); assert.equal(list.body.route, "auto");
	assert.equal((await inst.route("POST", "/api/sessions/abc/account", async () => ({ account: "nope" }))).status, 400);
	const r = await inst.route("POST", "/api/sessions/abc/account", async () => ({ account: "mbench" }));
	assert.deepEqual(r.body.account, { id: "mbench", pinned: true });
	assert.deepEqual(calls, ["abc"]);
	assert.deepEqual(inst.summary("abc"), { account: "mbench", accountPinned: true });
	registerHubPlugin("accounts", accountsHub(), accountsRelayAllowed);
	assert.ok(relayAllowed("/api/accounts", "GET")); assert.ok(relayAllowed("/api/sessions/abc/account", "POST"));
	assert.ok(!relayAllowed("/api/accounts", "POST"));
});

for (const [layout, viewport] of [["iPhone", { width: 402, height: 874 }], ["iPad", { width: 1180, height: 820 }], ["monitor", { width: 1920, height: 1080 }]]) {
	test(`phone (${layout}): Settings shows each account's ring and % left; the model sheet moves this session; footer keeps model and context only`, async t => {
		const { chromium } = await import("playwright");
		const { startRemoteHub } = await jiti.import("../plugins/remote/remote-hub.ts");
		const tk = "a".repeat(32), hub = await startRemoteHub({ token: tk, port: 0, plugins: [accountsHub()] }), browser = await chromium.launch();
		t.after(async () => { await browser.close(); await hub.close(); });
		const base = `http://127.0.0.1:${hub.port}`, headers = { authorization: `Bearer ${tk}`, "content-type": "application/json" };
		k.setSessionAccount("s1", { pin: undefined, active: "own" });
		await fetch(`${base}/agent/s1`, { method: "PUT", headers, body: JSON.stringify({ name: "s", cwd: "/tmp", busy: false, model: { id: "pix-anthropic/claude-opus-5-5", name: "Opus" }, models: [{ id: "pix-anthropic/claude-opus-5-5", name: "Opus" }], thinkingLevels: ["off"], thinking: "off", messages: [{ id: "u", role: "user", text: "hi" }] }) });
		const page = await browser.newPage({ viewport, hasTouch: layout !== "monitor" });
		const errors = []; page.on("pageerror", e => errors.push(e.message));
		await page.goto(`${base}/#token=${tk}`);
		await page.waitForSelector("#messages .msg");
		await page.waitForFunction(() => /Opus/.test(document.getElementById("piFooter")?.textContent || ""));
		await page.evaluate(() => document.querySelector("[data-pf-model]").click());
		await page.locator("#accountList [data-account=mbench]").waitFor();
		assert.equal(await page.locator("#accountList [data-account=auto]").getAttribute("aria-checked"), "true");
		assert.equal(await page.locator("#accountList [data-account=codex]").count(), 0, "Codex is not a Claude session account");
		await page.locator("#accountList [data-account=mbench]").click();
		await page.waitForFunction(() => document.querySelector("#accountList [data-account=mbench]")?.getAttribute("aria-checked") === "true");
		assert.equal(k.sessionAccounts().s1.pin, "mbench");
		await page.waitForFunction(() => document.querySelector("#accountList [data-account=mbench]")?.getAttribute("aria-checked") === "true");
		await page.keyboard.press("Escape");
		await page.evaluate(() => { document.getElementById("modelShade").click(); showAppearance(); });
		await page.evaluate(() => document.querySelector('[data-set-nav="accounts"]').click());
		await page.locator("#accountsRows .acct-row").first().waitFor();
		const text = await page.locator("#accountsRows").textContent();
		assert.match(text, /brookUsage 70% resets in 3 h/);
		assert.match(text, /apple \(Codex\)Usage 1% resets/);
		assert.doesNotMatch(text, /left/, "usage, not % left");
		assert.doesNotMatch(await page.locator("#piFooter").textContent(), /mbench|60%/, "footer: model and context only; usage lives in Settings > Accounts");
		assert.equal(await page.locator("#accountsRows .acct-ring").count(), 4);
		assert.equal(await page.locator('#accountsRows svg[aria-label="OpenAI"]').count(),2);
		assert.match(text,/HTTP 429 quota at/); assert.match(text,/Retry eligible after/);
		assert.match(text,/Cached usage is not proof of capacity/);
		page.once('dialog',d=>d.dismiss()); await page.locator('[data-remove-account="apple"]').click();
		assert.ok(k.inventory().some(a=>a.id==='apple'), 'cancel does not remove anything');
		await page.locator("#set-accounts").scrollIntoViewIfNeeded();
		await page.screenshot({ path: `.shots/accounts-${layout}.png` });
		assert.deepEqual(errors, []);
	});
}

 test("limit response does not freshen usage; removal requires explicit local-only confirmation", async () => {
 const before=k.usage().own.checkedAt; k.coolDown("own",{}); assert.equal(k.usage().own.checkedAt,before);
 const inst=accountsHub()({refreshSession(){}});
 assert.equal((await inst.route("POST","/api/accounts/remove",async()=>({id:"apple"}))).status,400);
 assert.ok(k.inventory().some(a=>a.id==="apple"));
 const r=await inst.route("POST","/api/accounts/remove",async()=>({id:"apple",confirm:"unregister-only"}));
 assert.equal(r.body.credentialsKept,true); assert.ok(!k.inventory().some(a=>a.id==="apple"));
 assert.ok((await import("node:fs")).existsSync(join(home,"auth.json")));
 assert.ok(accountsRelayAllowed("/api/accounts/remove","POST"));
 });
