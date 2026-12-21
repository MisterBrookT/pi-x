// @area models @speed pr
// @passes-on-base config PR 2a: fixture moved from the old accounts.json/knobs form to config.json (strict schema), behavior unchanged
// Accounts on the phone (Kaji's numbers): binding-window % left and reset, the account each session runs on,
// (a record of the account last used; no per-session pick, brook 11-09). No tokens ever reach the page.
import "./phi-host.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";
import { seed } from "../helpers/phi-state.mjs";
const jiti = createJiti(import.meta.url);
const home = mkdtempSync(join(tmpdir(), "phi-acct-")), helm = join(home, "helm");
process.env.PHI_AGY = ""; process.env.PHI_HOME = home; process.env.PHI_HELM_SESSIONS = helm;
mkdirSync(helm); writeFileSync(join(home,"auth.json"), "{}");
const prof = join(home, "claude-mb"); mkdirSync(prof); writeFileSync(join(prof, ".claude.json"), JSON.stringify({ oauthAccount: { accountUuid: "test" } }));
writeFileSync(join(home, "config.json"), JSON.stringify({ accounts: [{ id: "mbench", label: "mbench", configDir: prof }, { id: "own", label: "brook" }, {id:"apple",label:"apple",provider:"codex",dir:home}, {id:"crew",label:"crew",provider:"codex",dir:home}, {id:"retired",label:"retired",disabled:true}] }));
seed(home, "accounts-health.json", {own:{status:429,reason:"quota",at:Date.now()}});
const now = Date.now(), soon = new Date(now + 3 * 3600_000).toISOString();
seed(home, "accounts-usage.json", { own: { left: 30, resetsAt: soon, checkedAt: now }, mbench: { left: 80, checkedAt: now }, apple: {left:99,checkedAt:now,resetsAt:soon}, crew:{left:90,checkedAt:now}, _active: { id: "own" } });
writeFileSync(join(helm, "claude-limits-cache.json"), JSON.stringify({ five_hour_used_percent: 70, five_hour_resets_at: soon, seven_day_used_percent: 20 }));
writeFileSync(join(helm, "codex-limits-cache.json"), JSON.stringify({ seven_day_used_percent: 1, seven_day_resets_at: Math.round(now / 1000) + 86400 }));
const k = await jiti.import("../../plugins/account/accounts.ts");
const { accountRows, accountsHub, relay: accountsRelayAllowed } = await jiti.import("../../plugins/account/hub.ts");
const { relayAllowed } = await jiti.import("../../plugins/remote/transports/cloudflare/relay-agent.ts");
const { registerHubPlugin } = await jiti.import("../../plugins/core/hub-plugin.ts");

// plugins/account only holds the data (4u 11-13: "never picks"); the one decision (plugins/account/route-decide.ts) spreads
// sessions over accounts (brook 11-16). brook 12-06: there is no pin.
test("auto: a new session takes the account with the fewest live sessions; there is no pin", async () => {
	const { decide } = await jiti.import("../../plugins/account/route-decide.ts");
	const { evidence, seats } = await jiti.import("../../plugins/account/route-log.ts");
	const pick = (s = "new") => decide([{ model: "m", family: "claude" }], evidence(), [], Date.now(), seats(), s)?.accounts;
	assert.equal(k.plan, undefined, "plugins/account has no picker");
	assert.equal(pick()[0], "mbench", "no sessions: the order of accounts.json");
	k.recordAccountUsed("s1", "mbench");
	assert.equal(pick()[0], "own", "mbench has a live session now");
	assert.equal(pick("s1")[0], "mbench", "s1 keeps its account");
	assert.equal(k.choice, undefined); assert.equal(k.setChoice, undefined);
});

test("rows: Kaji's meaning (tighter window, its reset), Codex shown, nothing switchable (no pin), no secrets; a limit on record shows when the account may be tried again", async () => {
	k.recordUsage("own", { left: 30, resetsAt: soon });
	const { record } = await jiti.import("../../plugins/account/route-log.ts"); record(home, "phi-anthropic/m", "own", { kind: "limit", scope: "model", reset: now + 3600_000 }, now);
	const rows = accountRows(now);
	const own = rows.find(r => r.id === "own"), cx = rows.find(r => r.id === "apple");
	assert.equal(own.left, 30); assert.equal(own.resetsAt, soon); assert.equal(own.window, "5h");
	assert.equal(own.canSwitch, undefined); assert.equal(own.lastResponse.status,429); assert.equal(own.resting,true); assert.equal(own.retryEligible,false); assert.equal(own.retryAt, now + 3600_000); assert.equal(rows.find(r => r.id === "mbench").retryAt, undefined); assert.ok(own.observedAt>=now);
	assert.equal(cx.left, 99); assert.ok(rows.some(r=>r.id==="crew")); assert.ok(!rows.some(r=>r.id==="retired")); assert.equal(cx.canSwitch, undefined);
	assert.doesNotMatch(JSON.stringify(rows), /token|secret|configDir|credential|claude-mb/i);
});

test("hub: GET /api/accounts; no session account endpoint (brook 11-09); session rows carry the account last used", async () => {
	const calls = [];
	const inst = accountsHub()({ refreshSession: id => calls.push(id) });
	const list = await inst.route("GET", "/api/accounts", async () => ({}));
	assert.equal(list.status, 200); assert.equal(list.body.route, undefined, "no pin (brook 12-06)");
	assert.equal(inst.route("POST", "/api/sessions/abc/account", async () => ({ account: "mbench" })), undefined);
	assert.deepEqual(calls, []);
	k.recordAccountUsed("abc", "mbench");
	assert.deepEqual(inst.summary("abc"), { account: "mbench" });
	registerHubPlugin("accounts", accountsHub(), accountsRelayAllowed);
	assert.ok(relayAllowed("/api/accounts", "GET")); assert.ok(!relayAllowed("/api/sessions/abc/account", "POST"));
	assert.ok(!relayAllowed("/api/accounts", "POST"));
});

for (const [layout, viewport] of [["iPhone", { width: 402, height: 874 }], ["iPad", { width: 1180, height: 820 }], ["monitor", { width: 1920, height: 1080 }]]) {
	test(`phone (${layout}): Settings shows each account's ring and % left; the model sheet has no account pick (brook 11-09); footer keeps model and context only`, async t => {
		const { chromium } = await import("playwright");
		const { startRemoteHub } = await jiti.import("../../plugins/remote/hub/remote-hub.ts");
		const tk = "a".repeat(32), hub = await startRemoteHub({ token: tk, port: 0, plugins: [accountsHub()] }), browser = await chromium.launch();
		t.after(async () => { await browser.close(); await hub.close(); });
		const base = `http://127.0.0.1:${hub.port}`, headers = { authorization: `Bearer ${tk}`, "content-type": "application/json" };
		k.recordAccountUsed("s1", "own");
		await fetch(`${base}/agent/s1`, { method: "PUT", headers, body: JSON.stringify({ name: "s", cwd: "/tmp", busy: false, model: { id: "phi-anthropic/claude-opus-5-5", name: "Opus" }, models: [{ id: "phi-anthropic/claude-opus-5-5", name: "Opus" }], thinkingLevels: ["off"], thinking: "off", footer: { right: "Opus" }, messages: [{ id: "u", role: "user", text: "hi" }] }) });
		const page = await browser.newPage({ viewport, hasTouch: layout !== "monitor" });
		const errors = []; page.on("pageerror", e => errors.push(e.message));
		await page.goto(`${base}/#token=${tk}`);
		await page.waitForSelector("#messages .msg");
		// brook 11-10 (core step 4e): the footer's model label is the one the Mac ships (footer.right); the page builds none.
		await page.waitForFunction(() => /Opus/.test(document.getElementById("piFooter")?.textContent || ""));
		await page.evaluate(() => document.querySelector("[data-pf-model]").click());
		await page.locator("#modelSheet").waitFor();
		assert.equal(await page.locator("#modelSheet [data-account]").count(), 0, "no account pick (brook 11-09, 12-06)");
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
 const before=k.usage().own.checkedAt; k.noteOutcome("own",429,"quota"); assert.equal(k.usage().own.checkedAt,before);
 const inst=accountsHub()({refreshSession(){}});
 assert.equal((await inst.route("POST","/api/accounts/remove",async()=>({id:"apple"}))).status,400);
 assert.ok(k.inventory().some(a=>a.id==="apple"));
 const r=await inst.route("POST","/api/accounts/remove",async()=>({id:"apple",confirm:"unregister-only"}));
 assert.equal(r.body.credentialsKept,true); assert.ok(!k.inventory().some(a=>a.id==="apple"));
 assert.ok((await import("node:fs")).existsSync(join(home,"auth.json")));
 assert.ok(accountsRelayAllowed("/api/accounts/remove","POST"));
 });
