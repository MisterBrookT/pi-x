// @area 4u @speed ci
import { fyItems, fyStatus, fyClose, fyAdd } from "../helpers/fy-db.mjs";
import test from "node:test";
import { forYouHub, forYouRelayAllowed } from "../../plugins/foryou/hub.ts";
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, devices } from "playwright";
import { startRemoteHub } from "../../plugins/remote/hub/remote-hub.ts";
import { dismissItem, readPending } from "../../plugins/foryou/proactive-store.ts";
import { relayAllowed } from "../../plugins/remote/transports/cloudflare/relay-agent.ts";
import { parseInbox } from "../../plugins/foryou/proactive.ts";

const token = "foryou-token-1234567890";
const item = (id, extra = {}) => ({ id, at: new Date().toISOString(), source: "Group", sourceKey: "feishu:c", title: `Title ${id}`, why: `Why ${id}`, action: "Draft a reply", refs: [], howToRead: "lark-cli ...", status: "pending", ...extra });

// The timeline is rows; tap one to open its post (with buttons). Waits for the post page.
const openPost = async (scope, id) => { const row = scope.locator(`.tl-post[data-fy="${id}"] .tl-title`); await row.waitFor({ timeout: 12000 }); await row.click(); const post = scope.locator(`.fd .tl-post[data-fy="${id}"]`).filter({ visible: true }).first(); await post.waitFor({ timeout: 8000 }); return post; };
async function folder(t) {
  const dir = await mkdtemp(join(tmpdir(), "phi-foryou-"));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }));
  return dir;
}

// The card feed: one quiet line; tap it for the rows, tap a row for the full card.
const openCard = async (page, i = 0) => { const head = page.locator(".feed-head"); await head.waitFor({ timeout: 8000 }); if (await head.getAttribute("aria-expanded") !== "true") await head.click(); await page.locator(".feed-row").nth(i).click(); };

// brook 11-10 flat rewrite: no main button, no handoff (actItem removed). × still leaves the list, newest first.
test("store: × leaves the list; a handled item cannot be dropped twice", async t => {
  const dir = await folder(t);
  writeFileSync(join(dir, "inbox.jsonl"), [item("a"), item("b")].map(x => JSON.stringify(x)).join("\n") + "\n");
  assert.deepEqual(readPending(dir).map(i => i.id), ["b", "a"], "newest first");
  assert.equal(dismissItem("b", dir), true);
  assert.equal(dismissItem("b", dir), false, "already handled");
  assert.deepEqual(readPending(dir).map(i => i.id), ["a"]);
});

test("relay lets the phone use 4u, and nothing broader", () => {
  assert.ok(forYouRelayAllowed("/api/foryou", "GET"));
  assert.ok(!forYouRelayAllowed("/api/foryou/abc_1/act", "POST"), "no act route since the 11-10 flat rewrite");
  assert.ok(forYouRelayAllowed("/api/foryou/abc_1/dismiss", "POST"));
  assert.ok(!forYouRelayAllowed("/api/foryou/abc/delete", "POST"));
  assert.ok(!forYouRelayAllowed("/api/foryou/../x/act", "POST"));
});

test.skip("(superseded: fixed Do it, Later, Done, Discuss on every post) hub: 4u shows the same list, pushes new items, and Do it / Not now work from the phone", async t => {
  const dir = await folder(t);
  writeFileSync(join(dir, "inbox.jsonl"), JSON.stringify(item("a")) + "\n");
  const pushes = [];
  const push = { notify: async m => { pushes.push(m); }, add: async () => {}, publicKey: "k" };
  const started = [];
  const hub = await startRemoteHub({ token, port: 0, home: dir, push, plugins: [forYouHub({ dir, start: async p => { started.push(p); }, act: async id => dismissItem(id, dir) || undefined })] });
  t.after(() => hub.close());
  const base = `http://127.0.0.1:${hub.port}`;
  const auth = { authorization: `Bearer ${token}`, "content-type": "application/json" };

  assert.equal((await fetch(`${base}/api/foryou`)).status, 401);
  const view = await (await fetch(`${base}/api/foryou`, { headers: auth })).json();
  assert.deepEqual(view.pending.map(i => i.id), ["a"]);
  assert.ok(!("howToRead" in view.pending[0]), "no internal commands leak to the phone");

  const browser = await chromium.launch({ headless: true, ...(process.env.PHI_TEST_BROWSER_PATH ? { executablePath: process.env.PHI_TEST_BROWSER_PATH } : {}) });
  t.after(() => browser.close());
  const page = await browser.newPage({ ...devices["iPhone 13"], colorScheme: process.env.PHI_DARK ? "dark" : "light" });
  await page.addInitScript(() => { if (!localStorage.phiFyView) localStorage.phiFyView = "feed"; });
  const errors = []; page.on("pageerror", e => errors.push(e.message));
  await page.goto(`${base}/#token=${token}`);
  // Main chat stays clean: no bell in the header (brook 11-03: removed); 4u opens from the sidebar row.
  assert.equal(await page.locator("#forYouOpen, #forYouDot, .bell").count(), 0, "no bell");
  await page.evaluate(() => setDrawer(true));
  await page.locator("#sessions .row[data-id=phi-foryou]").click();
  await page.getByText("Title a").waitFor();
  assert.equal(await page.locator("#form #forYou").count(), 0, "not in the composer");
  // Cards: each loop shows source, why, and its buttons at once (brook prefers cards to bare rows).
  assert.ok(await page.getByText("Why a").isVisible(), "card shows why");
  // Lines of work stay inside the agent: the page never shows them.
  writeFileSync(join(dir, "lines.json"), JSON.stringify([{ id: "train", name: "Jev training", state: "Round 1 done", updated: "x" }]));
  await page.waitForTimeout(500);
  assert.equal(await page.getByText("Jev training").count(), 0, "no lines on the page");
  // A source that keeps failing shows as one calm line at the top of 4u.
  writeFileSync(join(dir, "health.json"), JSON.stringify({ problems: [{ text: "Feishu: login expired (3 chats)", since: "x" }] }));
  await page.locator(".fy-warn", { hasText: /^Feishu paused$/ }).waitFor({ timeout: 12000 });
  assert.match(await page.locator(".fy-warn").getAttribute("title"), /login expired/, "the detail is one tap/hover away, not on the page");
  // DingTalk without Mac permission shows its own line; it disappears once DingTalk reads again.
  const { trackHealth, healthSummary } = await import("../../plugins/foryou/proactive.ts");
  const ding = trackHealth({}, [{ source: "DingTalk", error: "DingTalk local read timed out after 60000ms; grant phi App Data / Full Disk Access permission for DingTalk" }], [], "x");
  writeFileSync(join(dir, "health.json"), JSON.stringify({ state: ding, problems: healthSummary(ding) }));
  await page.locator(".fy-warn", { hasText: /^DingTalk paused$/ }).waitFor({ timeout: 12000 });
  const healed = trackHealth(ding, [], ["DingTalk"], "y");
  writeFileSync(join(dir, "health.json"), JSON.stringify({ state: healed, problems: healthSummary(healed) }));
  await page.locator(".fy-warn").waitFor({ state: "detached", timeout: 12000 });
  // Lost Full Disk Access: one plain line that names the fix's subject, not "Phi paused".
  const { sealedReason } = await import("../../plugins/foryou/access.ts");
  const fda = trackHealth({}, [{ source: "WeChat: a", error: sealedReason("wechat", false) }, { source: "DingTalk", error: sealedReason("dingtalk", false) }], [], "x");
  writeFileSync(join(dir, "health.json"), JSON.stringify({ state: fda, problems: healthSummary(fda) }));
  await page.locator(".fy-warn", { hasText: /^Phi Proactive lost Full Disk Access$/ }).waitFor({ timeout: 12000 });
  writeFileSync(join(dir, "health.json"), JSON.stringify({ state: {}, problems: [] }));
  await page.locator(".fy-warn").waitFor({ state: "detached", timeout: 12000 });
  await page.locator("#closeForYou").click();
  fyAdd(dir, item("n1", { at: new Date(Date.now() + 1000).toISOString() }));
  await page.evaluate(() => setDrawer(true));
  await page.locator("#sessions .row[data-id=phi-foryou]").click();
  fyClose(dir, "n1");
  await page.locator('[data-fy="n1"]').waitFor({ state: "detached", timeout: 8000 });
  pushes.length = 0;

  // A new item appears on the Mac side: the phone list updates and a push goes out.
  fyAdd(dir, item("b", { source: "DingTalk: Research", sourceKey: "dingtalk:research" }));
  await page.getByText("Title b").waitFor({ timeout: 8000 });
  assert.deepEqual(pushes.map(p => [p.body, p.foryou]), [["Title b", true]], "push opens 4u");
  assert.equal(await page.locator('[data-fy-tab]').count(), 0, "one feed, no tabs");
  // Transparency: an open row says where it came from, and each button says where it runs and what it does.
  fyAdd(dir, item("c", { button: "Start test", due: "2099-01-20", project: "~/w/nd", choices: [{ label: "Start test", run: "new", prompt: "Run the Databento test" }] }));
  await page.locator('.tl-post[data-fy="c"]').waitFor({ timeout: 8000 });
  assert.match(await page.locator('.tl-post[data-fy="c"] .tl-meta').textContent(), /via Feishu[\s\S]*(now|\dm)[\s\S]*due/);
  assert.match(await page.locator('.tl-post[data-fy="c"] .tl-act.main').textContent(), /Start test/, "the loop's own choice is the post's main action");
  appendFileSync(join(dir, "inbox.jsonl"), JSON.stringify({ id: "a", prepared: "Draft: Hi, here is the list" }) + "\n");
  await page.waitForTimeout(1500);
  await openPost(page, "a");
  assert.match(await page.locator(".fd .tl-thread .tl-c-prepared").textContent(), /Pi[\s\S]*Draft: Hi, here is the list[\s\S]*▸ show/, "the draft is a Pi comment, folded");
  assert.equal(await page.locator(".fd .fp-prep").count(), 0, "no Prepared box");
  await page.locator("[data-fy-back]").click();
  // The post page is the feed post, whole, with its own small actions.
  await openPost(page, "c");
  assert.match(await page.locator('.fd .tl-post[data-fy="c"] .tl-act.main').textContent(), /Start test/);
  await page.locator('.fd [data-fy="c"] [data-fy-act="later"]').click();
  await page.locator('.tl-post[data-fy="c"]').waitFor({ state: "detached" });
  assert.match(readFileSync(join(dir, "inbox.jsonl"), "utf8"), /"id":"c","status":"later","wakeAt":"2099-01-19/);

  await openPost(page, "b");
  await page.locator('.fd [data-fy="b"] [data-fy-act="dismiss"]').click();
  await page.locator('.tl-post[data-fy="b"]').waitFor({ state: "detached" });
  assert.equal(fyStatus(dir, "b"), "dismissed");

  await openPost(page, "a");
  const label = (await page.locator('.fd [data-fy="a"] [data-fy-choice="0"]').textContent()).trim();
  await page.locator('.fd [data-fy="a"] [data-fy-choice="0"]').click();
  // Receipt: the post stays, shows "You: <what you tapped>" and a live status line, not a vanishing card.
  await page.locator('#forYouPage').getByText("Got it. Pi is on it").or(page.locator('.tl-comment.tl-c-you', { hasText: label })).first().waitFor();
  await page.locator('[data-fy-back]').first().click().catch(() => {});
  await page.locator('.tl-post[data-fy="a"] .tl-comment.tl-c-you', { hasText: label }).waitFor();
  await page.locator('.tl-post[data-fy="a"] .tl-prog').waitFor();
  assert.match(readFileSync(join(dir, "inbox.jsonl"), "utf8"), new RegExp('"id":"a".*brook tapped: ' + label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.equal(started.length, 1, "Do it here goes to 4u");
  assert.match(started[0], /Draft a reply/);
  assert.equal(await page.locator("#forYouPage").isHidden(), false, "the page stays; brook sees the result");
  assert.equal(await page.locator("#forYou").getByText("All clear").count(), 0, "no big empty state");
  assert.equal(await page.locator(".fp:not(.fw)", { hasText: "Title c" }).count(), 0, "parked loops leave the feed");

  // ✓ Done on a card closes it as "done" (he handled it), not "dismissed".
  fyAdd(dir, item("d"));
  await openPost(page, "d");
  await page.locator('.fd .tl-post[data-fy="d"] [data-fy-act="done"]').click();
  await page.locator('.tl-post[data-fy="d"]').waitFor({ state: "detached" });
  assert.equal(fyStatus(dir, "d"), "done");
  assert.equal(await page.locator('.tl-post[data-fy="d"]').count(), 0, "closed loops leave the timeline");
  assert.deepEqual(errors, []);
});

test("hub: × on a card (answer no) closes it silently: nothing reaches the 4u chat, no new tab", async t => {
  const dir = await folder(t);
  writeFileSync(join(dir, "inbox.jsonl"), [item("a")].map(x => JSON.stringify(x)).join("\n") + "\n");
  let launched = 0;
  const hub = await startRemoteHub({ token, port: 0, home: dir, plugins: [forYouHub({ dir, act: async () => { launched++; }, start: async () => { launched++; } })] });
  t.after(() => hub.close());
  const base = `http://127.0.0.1:${hub.port}`;
  const auth = { authorization: `Bearer ${token}`, "content-type": "application/json" };
  await fetch(`${base}/agent/phi-foryou`, { method: "PUT", headers: auth, body: JSON.stringify({ name: "4u", cwd: dir, busy: false, messages: [] }) });
  /* brook 11-09: x closes silently: nothing reaches the 4u chat. */
  assert.equal((await fetch(`${base}/api/foryou/a/card`, { method: "POST", headers: auth, body: JSON.stringify({ answer: "no" }) })).status, 200);
  const quiet = await (await fetch(`${base}/agent/phi-foryou/next?wait=0`, { headers: auth })).json();
  assert.ok(!JSON.stringify(quiet).includes("[decision]"), "no message for x");
  assert.equal(fyItems(dir).find(i => i.id === "a").status, "dismissed");
  assert.equal(launched, 0, "no tab started or resumed");
});


test("phone composer: typing @ suggests 4u items and a tap inserts the mention that is sent", async t => {
  const dir = await folder(t);
  writeFileSync(join(dir, "inbox.jsonl"), [item("a1"), item("b2", { title: "Noel backtest" })].map(x => JSON.stringify(x)).join("\n") + "\n");
  const hub = await startRemoteHub({ token, port: 0, home: dir, plugins: [forYouHub({ dir })] });
  t.after(() => hub.close());
  const base = `http://127.0.0.1:${hub.port}`, auth = { authorization: `Bearer ${token}` };
  await fetch(`${base}/agent/s1`, { method: "PUT", headers: auth, body: JSON.stringify({ name: "S", named: true, cwd: dir, busy: false, messages: [{ role: "user", text: "hello there" }] }) });
  const browser = await chromium.launch({ headless: true, ...(process.env.PHI_TEST_BROWSER_PATH ? { executablePath: process.env.PHI_TEST_BROWSER_PATH } : {}) });
  t.after(() => browser.close());
  const page = await browser.newPage({ ...devices["iPhone 13"], colorScheme: process.env.PHI_DARK ? "dark" : "light" });
  await page.addInitScript(() => { if (!localStorage.phiFyView) localStorage.phiFyView = "feed"; });
  const errors = []; page.on("pageerror", e => errors.push(e.message));
  await page.addInitScript(() => { localStorage.phiRemoteSession = "s1"; });
  await page.goto(`${base}/#token=${token}`);
  await page.getByText("hello there").waitFor();
  const list = page.getByRole("listbox", { name: "4u items" });
  await page.locator("#input").click();
  await page.keyboard.type("check @");
  await list.waitFor();
  assert.equal(await list.getByRole("option").count(), 2);
  await page.keyboard.type("noe");
  assert.equal(await list.getByRole("option").count(), 1);
  await list.getByRole("option").first().click();
  assert.equal(await page.locator("#input").inputValue(), "check @foryou:b2 ");
  assert.equal(await list.isHidden(), true);
  await page.keyboard.type("x");
  assert.equal(await list.isHidden(), true, "no list once the word is done");
  assert.deepEqual(errors, []);
});

const launch = async () => chromium.launch({ headless: true, ...(process.env.PHI_TEST_BROWSER_PATH ? { executablePath: process.env.PHI_TEST_BROWSER_PATH } : {}) });

test.skip("(superseded: fixed Do it, Later, Done, Discuss on every post) 4u is a feed of posts; the chat sits behind the Shiba button; the main move says where and runs there", async t => {
  const dir = await folder(t);
  writeFileSync(join(dir, "inbox.jsonl"), JSON.stringify(item("j1", { title: "Send the data", action: "Package it", prepared: "Found tracks.json\nMango has the snapshot\nline 3", choices: [{ label: "Ask Mango", run: "s1", prompt: "Package the newest data" }, { label: "Discuss", run: "discuss" }] })) + "\n");
  const hub = await startRemoteHub({ token, port: 0, home: dir, plugins: [forYouHub({ dir })] });
  t.after(() => hub.close());
  const base = `http://127.0.0.1:${hub.port}`, auth = { authorization: `Bearer ${token}` };
  await fetch(`${base}/agent/s1`, { method: "PUT", headers: auth, body: JSON.stringify({ name: "mango", named: true, cwd: dir, busy: false, messages: [{ role: "user", text: "hello there" }] }) });
  await fetch(`${base}/agent/phi-foryou`, { method: "PUT", headers: auth, body: JSON.stringify({ name: "4u", named: true, cwd: dir, busy: false, messages: [{ role: "user", text: "hi foryou" }, { role: "assistant", text: "Morning. Two things today." }] }) });
  const browser = await launch(); t.after(() => browser.close());
  const page = await browser.newPage({ ...devices["iPhone 13"], colorScheme: process.env.PHI_DARK ? "dark" : "light" });
  await page.addInitScript(() => { if (!localStorage.phiFyView) localStorage.phiFyView = "feed"; });
  const errors = []; page.on("pageerror", e => errors.push(e.message));
  await page.addInitScript(() => { localStorage.phiRemoteSession = "s1"; localStorage.phiFyView = "feed"; });
  await page.goto(`${base}/#token=${token}`);
  await page.getByText("hello there").waitFor();
  assert.equal(await page.locator("#messages .fp, #messages [data-job]").count(), 0, "work sessions show no posts");
  await page.evaluate(() => setDrawer(true));
  await page.locator("#sessions .row[data-id=phi-foryou]").waitFor();
  assert.equal(await page.locator("#sessions .row[data-id=phi-foryou] .row-count").textContent(), "1");
  assert.equal(await page.locator('#sessions .row[data-id="phi-foryou"]').count(), 0, "not mixed with sessions");
  await page.locator("#sessions .row[data-id=phi-foryou]").click();
  await page.locator('#messages .tl-post[data-fy="j1"]').waitFor();
  assert.equal(await page.locator("#forYouPage").isHidden(), true, "one page: the 4u chat itself");
  const post = await openPost(page.locator("#messages"), "j1");
  assert.equal(await page.locator("#messages .job-card, #messages .feed-head, #messages .ln-box").count(), 0, "no second card UI");
  assert.doesNotMatch(await page.locator("#messages").textContent(), /Morning\. Two things today\./, "the feed shows posts, not the chat");
  assert.equal(await page.locator("#input").isVisible(), false, "no composer on the feed");
  assert.equal(await page.locator("#messages .fd .fp-prep").count(), 0, "no Prepared box");
  assert.match(await page.locator("#messages .fd .tl-c-prepared").textContent(), /Found tracks.json/, "the draft is a comment");
  assert.match(await post.locator(".tl-act.main").textContent(), /Ask Mango/);
  for (const b of await post.locator("button:visible").all()) assert.ok((await b.boundingBox()).height >= 40, "touch-sized");
  if (process.env.PHI_SHOT) { await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))); await page.screenshot({ path: process.env.PHI_SHOT }); }
  // "Chat" (top right) opens the chat (the composer talks to 4u); "Feed" goes back.
  assert.equal(await page.getByRole("button", { name: "Back to the chat" }).boundingBox().then(b => b.height >= 38), true);
  await page.getByRole("button", { name: "Back to the chat" }).click();
  await page.getByText("Morning. Two things today.").waitFor();
  assert.equal(await page.locator("#messages .fp").count(), 0, "chat sheet has no posts");
  assert.equal(await page.locator("#input").isVisible(), true);
  const toFy = fetch(`${base}/agent/phi-foryou/next`, { headers: auth }).then(r => r.json());
  await page.locator("#input").fill("what's left today?");
  await page.locator("#send").click();
  assert.match((await toFy).prompts[0], /what's left today\?/);
  await page.getByRole("button", { name: "Show the feed" }).click();
  await post.waitFor();
  const next = fetch(`${base}/agent/s1/next`, { headers: auth }).then(r => r.json());
  await post.locator(".tl-act.main").click();
  assert.match((await next).prompts[0], /Package the newest data/);
  const [it] = fyItems(dir);
  assert.equal(it.status, "onit"); assert.equal(it.session, "s1");
  assert.deepEqual(errors, []);
});

test.skip("(superseded: brook asked for one item = one post, never grouped) related asks in one line of work share one card, and one answer handles them all", async t => {
  const dir = await folder(t);
  writeFileSync(join(dir, "lines.json"), JSON.stringify([{ id: "bench", name: "News bench", state: "s", updated: "x" }]));
  writeFileSync(join(dir, "inbox.jsonl"), [item("g1", { at: "2026-10-01T00:00:00Z", line: "bench", title: "Curve for Oak" }), item("g2", { at: "2026-10-02T00:00:00Z", line: "bench", title: "Data for 高峰64" }), item("g3", { at: "2026-10-03T00:00:00Z", title: "Other thing" })].map(x => JSON.stringify(x)).join("\n") + "\n");
  const { waitingCards, answerCard } = await import("../../plugins/foryou/proactive-store.ts");
  const cards = waitingCards(dir);
  assert.deepEqual(cards.map(c => c.id), ["g1", "g3"], "one card per line");
  assert.deepEqual(cards[0].related.map(r => r.title), ["Data for 高峰64"]);
  assert.equal(cards[0].line, "News bench");
  const r = answerCard("g1", "choice", { choice: 0, dir });
  assert.match(r.here, /also covers these related asks[\s\S]*id=g2/);
  const st = Object.fromEntries(fyItems(dir).map(i => [i.id, i.status]));
  assert.deepEqual(st, { g1: "onit", g2: "onit", g3: "pending" });
  answerCard("g3", "later", { dir });
  assert.equal(waitingCards(dir).length, 0);
  // The phone shows the related ask on the card.
  writeFileSync(join(dir, "inbox.jsonl"), [item("h1", { line: "bench", title: "Curve for Oak" }), item("h2", { line: "bench", title: "Data for 高峰64" })].map(x => JSON.stringify(x)).join("\n") + "\n");
  const hub = await startRemoteHub({ token, port: 0, home: dir, plugins: [forYouHub({ dir })] });
  t.after(() => hub.close());
  const base = `http://127.0.0.1:${hub.port}`, auth = { authorization: `Bearer ${token}` };
  await fetch(`${base}/agent/phi-foryou`, { method: "PUT", headers: auth, body: JSON.stringify({ name: "4u", named: true, cwd: dir, busy: false, messages: [{ role: "user", text: "hi" }] }) });
  const browser = await launch(); t.after(() => browser.close());
  const page = await browser.newPage({ ...devices["iPhone 13"], colorScheme: process.env.PHI_DARK ? "dark" : "light" });
  await page.addInitScript(() => { if (!localStorage.phiFyView) localStorage.phiFyView = "feed"; });
  await page.addInitScript(() => { localStorage.phiRemoteSession = "phi-foryou"; });
  await page.goto(`${base}/#token=${token}`);
  // On the phone a line with 2+ open asks is ONE post: newest as the body, the rest as a muted "Also"; no counts.
  const group = page.locator('#messages .tl-group[data-fy-detail="l:bench"]');
  await group.waitFor();
  assert.equal(await page.locator('#messages .tl-post').count(), 1, "one post for the line");
  assert.match(await group.locator(".tl-meta").textContent(), /News bench/);
  assert.match(await group.locator(".tl-also").textContent(), /^Also: (Curve for Oak|Data for 高峰64)$/);
  assert.doesNotMatch(await group.textContent(), /\b2\b|\+1/, "no counts");
  // Tap: the line's page, each ask a reply row with its own small actions.
  await group.locator(".tl-title").click();
  // Tap: the page leads with the card's ask (full, with actions); the other ask follows as a reply row.
  await page.locator('#messages .fd .tl-sub').first().waitFor();
  assert.equal(await page.locator('#messages .fd .tl-full').count(), 1);
  assert.equal(await page.locator('#messages .fd .tl-sub').count(), 1);
  assert.equal(await page.locator('#messages .fd .tl-sub [data-fy-act="done"]').count(), 1, "inline actions per ask");
  // The line chip still filters to plain posts.
  await page.locator("#messages [data-fy-back]").click();
  await page.locator('#messages [data-tl-line="bench"]').click();
  await page.locator('#messages .tl-post[data-fy="h2"]').waitFor();
  if (process.env.PHI_SHOT) { await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))); await page.screenshot({ path: process.env.PHI_SHOT }); }
});

test("4u at work: one steady status line (doing, waiting on, cards); no tool rows, no lines box", async t => {
  const dir = await folder(t);
  writeFileSync(join(dir, "lines.json"), JSON.stringify([{ id: "bench", name: "News bench", state: "s", updated: "x" }]));
  writeFileSync(join(dir, "inbox.jsonl"), JSON.stringify(item("q1")) + "\n");
  const hub = await startRemoteHub({ token, port: 0, home: dir, plugins: [forYouHub({ dir })] });
  t.after(() => hub.close());
  const base = `http://127.0.0.1:${hub.port}`, auth = { authorization: `Bearer ${token}` };
  const put = (extra) => fetch(`${base}/agent/phi-foryou`, { method: "PUT", headers: auth, body: JSON.stringify({ name: "4u", named: true, cwd: dir, busy: true, messages: [{ role: "user", text: "hi" }, { role: "assistant", text: "", tools: [{ id: "t1", name: "bash", label: "ls -t ~/.pi/agent/chat", input: "ls", output: "x" }, ...extra] }], ...(extra.length ? {} : { peerWait: "Waiting for phi" }) }) });
  await put([{ id: "t2", name: "chat", label: "send to phi" }]);
  const browser = await launch(); t.after(() => browser.close());
  const page = await browser.newPage({ ...devices["iPhone 13"], colorScheme: process.env.PHI_DARK ? "dark" : "light" });
  await page.addInitScript(() => { localStorage.phiRemoteSession = "phi-foryou"; });
  await page.goto(`${base}/#token=${token}`);
  await page.waitForFunction(() => current?.id === "phi-foryou"); await page.evaluate(() => { fyChat = false; renderChat(true); });
  const st = page.locator("#messages .fy-status");
  await st.waitFor();
  assert.match(await st.textContent(), /^Messaging a session…$/);
  for (const sel of [".activity", ".ln-box", ".job-waitline", "#thinking:not([hidden]) .bubble.typing", "#messages .job-card"]) assert.equal(await page.locator(sel).count(), 0, sel);
  assert.doesNotMatch(await page.locator("#messages").textContent(), /ls -t/);
  await put([]);
  await page.waitForFunction(() => /^Thinking/.test(document.querySelector("#messages .fy-status")?.textContent || ""));
  assert.match(await st.textContent(), /^Thinking…$/, "the wait is in the footer, not the status row");
  // brook 11-02: waits never show above the input (one spinner, like the Mac); the feed keeps its one status line.
  await page.waitForTimeout(300); assert.equal(await page.locator("#phoneWaits .sr-t").textContent(), "");
  assert.equal(await page.locator("#messages .fy-status").count(), 1, "one steady row, updated in place");
  if (process.env.PHI_SHOT) { await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))); await page.screenshot({ path: process.env.PHI_SHOT }); }
});

test.skip("(superseded: fixed Do it, Later, Done, Discuss on every post) feed in the 4u chat: posts like a social timeline; Reply is a comment to 4u; Working tab", async t => {
  const dir = await folder(t);
  writeFileSync(join(dir, "lines.json"), JSON.stringify([{ id: "bench", name: "News bench", state: "s", updated: "x" }]));
  writeFileSync(join(dir, "inbox.jsonl"), [
    item("p1", { source: "WeChat: 千羽", sourceKey: "wechat:x", title: "Dinner tonight: 赶海去 BBQ", why: "She is waiting for your OK on the place.", prepared: "EFC T9, ~¥103/person, 18:30" }),
    item("p2", { title: "Oak wants backtest charts", due: "2099-01-20", at: "2026-10-01T00:00:00Z" }),
    item("p3", { line: "bench", status: "onit", session: "s1", title: "Backtest fixes", note: "mango: 3 of 5 fixed" }),
  ].map(x => JSON.stringify(x)).join("\n") + "\n");
  const hub = await startRemoteHub({ token, port: 0, home: dir, plugins: [forYouHub({ dir })] });
  t.after(() => hub.close());
  const base = `http://127.0.0.1:${hub.port}`, auth = { authorization: `Bearer ${token}` };
  await fetch(`${base}/agent/phi-foryou`, { method: "PUT", headers: auth, body: JSON.stringify({ name: "4u", named: true, cwd: dir, busy: false, messages: [{ role: "user", text: "hi" }] }) });
  const browser = await launch(); t.after(() => browser.close());
  const page = await browser.newPage({ ...devices["iPhone 13"], colorScheme: process.env.PHI_DARK ? "dark" : "light" });
  await page.addInitScript(() => { if (!localStorage.phiFyView) localStorage.phiFyView = "feed"; });
  const errors = []; page.on("pageerror", e => errors.push(e.message));
  await page.goto(`${base}/#token=${token}`);
  await page.evaluate(() => document.querySelector("#sessions .row[data-id=phi-foryou]").click());
  const post = page.locator('#messages .tl-post[data-fy="p1"]');
  await post.waitFor();
  assert.equal(await page.locator("#forYouPage").isHidden(), true, "one page: the bell opens the 4u chat");
  assert.match(await post.locator(".tl-meta").textContent(), /千羽[\s\S]*via WeChat[\s\S]*(now|\dm)/);
  assert.equal(await page.locator("#messages .tl-post").count(), 3, "one post per open loop, in progress included");
  assert.match(await page.locator('#messages .tl-post[data-fy="p3"]').textContent(), /Backtest fixes[\s\S]*3 of 5 fixed/, "in-progress posts show the latest note");
  if (process.env.PHI_SHOT) { await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))); await page.screenshot({ path: process.env.PHI_SHOT }); }
  // Ask Pi = a comment under the post: it goes to 4u as brook's instruction.
  await post.locator("[data-tl-ask]").click();
  await post.locator(".tl-reply textarea").fill("Say OK, I'll be there at 18:30");
  const next = fetch(`${base}/agent/phi-foryou/next`, { headers: auth }).then(r => r.json());
  await post.locator("[data-fy-comment]").click();
  assert.match((await next).prompts[0], /I'll be there at 18:30/);
  // Regression: a sideways swipe no longer removes a post; removing is an explicit tap on its page.
  const card = page.locator('#messages .tl-post[data-fy="p2"]');
  await card.waitFor();
  const touch = async (type, dx) => card.evaluate((el, [type, dx]) => { const r = el.getBoundingClientRect(), t = new Touch({ identifier: 1, target: el, clientX: r.x + 40 + dx, clientY: r.y + 20 }); el.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true, touches: type === "touchend" ? [] : [t], changedTouches: [t] })); }, [type, dx]);
  await touch("touchstart", 0); for (const dx of [20, 80, 160, 260]) await touch("touchmove", dx); await touch("touchend", 260);
  await page.waitForTimeout(800);
  assert.equal(await card.count(), 1, "swipe does not remove");
  assert.notEqual(fyStatus(dir, "p2"), "dismissed");
  assert.equal(await page.locator("[data-fy-swipe]").count(), 0);
  await page.evaluate(() => document.body.classList.remove("open", "files-open"));
  await openPost(page.locator("#messages"), "p2");
  await page.locator('#messages .fd [data-fy="p2"] [data-fy-act="dismiss"]').click();
  await page.locator('#messages .tl-post[data-fy="p2"]').waitFor({ state: "detached" });
  assert.equal(fyStatus(dir, "p2"), "dismissed");
  // Lines of work can still be retired (not deleted).
  assert.equal((await fetch(`${base}/api/foryou/line/bench/hide`, { method: "POST", headers: auth })).status, 200);
  assert.equal(JSON.parse(readFileSync(join(dir, "lines.json"), "utf8"))[0].hidden, true);
  assert.deepEqual(errors, []);
});

test.skip("(superseded: fixed Do it, Later, Done, Discuss on every post) phone: session buttons use unique board names with a short hint; a card naming a session offers only that one", async t => {
  const dir = await folder(t);
  const chat = join(dir, "chat"); process.env.PHI_CHAT_DIR = chat; process.env.PHI_PROACTIVE_DIR = dir;
  t.after(() => { delete process.env.PHI_CHAT_DIR; delete process.env.PHI_PROACTIVE_DIR; });
  for (const [s, n] of [["m1", "mango"], ["m2", "mango-2"], ["m3", "mango-3"]]) { mkdirSync(join(chat, n), { recursive: true }); writeFileSync(join(chat, n, "me.json"), JSON.stringify({ name: n, session: s, cwd: dir, pid: process.pid, at: 0 })); }
  writeFileSync(join(dir, "status.json"), JSON.stringify({ m2: { line: "Three y2 GPU jobs are running; Kestrel waits" } }));
  writeFileSync(join(dir, "inbox.jsonl"), JSON.stringify(item("k1", { project: dir, choices: [{ label: "Fix it", run: "m2", prompt: "Patch" }] })) + "\n");
  const hub = await startRemoteHub({ token, port: 0, home: dir, plugins: [forYouHub({ dir })] });
  t.after(() => hub.close());
  const base = `http://127.0.0.1:${hub.port}`, auth = { authorization: `Bearer ${token}` };
  for (const id of ["m1", "m2", "m3"]) await fetch(`${base}/agent/${id}`, { method: "PUT", headers: auth, body: JSON.stringify({ name: "mango", named: true, cwd: dir, busy: false, messages: [] }) });
  const browser = await launch(); t.after(() => browser.close());
  const page = await browser.newPage({ ...devices["iPhone 13"], colorScheme: process.env.PHI_DARK ? "dark" : "light" });
  await page.addInitScript(() => { if (!localStorage.phiFyView) localStorage.phiFyView = "feed"; });
  await page.goto(`${base}/#token=${token}`);
  await page.evaluate(() => document.querySelector("#sessions .row[data-id=phi-foryou]").click());
  const k1 = await openPost(page.locator("#forYouPage"), "k1");
  assert.equal(await k1.locator(".tl-act.main").textContent(), "Fix it", "only the named session's move");
  assert.equal(await k1.locator("[data-fy-choice]").count(), 1);
});

test("judge prompt: a question @-addressed to someone else is theirs; already-tracked work updates its line instead of a new loop", async () => {
  const { judgePrompt } = await import("../../plugins/foryou/proactive.ts");
  const p = judgePrompt({ me: "brook", memory: "", source: { name: "g", kind: "feishu" }, context: [], fresh: [], pending: [], now: "x" });
  assert.match(p, /@mentions someone else[\s\S]*that question is\s+theirs/);
  assert.match(p, /already tracked or already done[\s\S]*do not create a new loop/);
});

test.skip("(superseded: brook asked for one item = one post, never grouped) job: a line of work with several loops is ONE card with its loops as tasks; 4u can merge lines into one job", async t => {
  const dir = await folder(t);
  writeFileSync(join(dir, "lines.json"), JSON.stringify([{ id: "jev-training", name: "Jev training", state: "s", updated: "x" }, { id: "mango-product", name: "Mango product", state: "s", updated: "x" }, { id: "live-arena", name: "Live arena", state: "s", updated: "x" }]));
  writeFileSync(join(dir, "inbox.jsonl"), [item("k1", { line: "jev-training", title: "Deploy Kestrel", status: "onit", session: "s-m2", note: "Bench running" }), item("k2", { line: "mango-product", title: "Review Kestrel doc" }), item("k3", { line: "live-arena", title: "Arena page", status: "onit", session: "s-m3" })].map(x => JSON.stringify(x)).join("\n") + "\n");
  const { mergeJobLines, forYouView } = await import("../../plugins/foryou/proactive-store.ts");
  assert.equal(mergeJobLines(["nope"], { id: "x" }, dir), undefined, "nothing to merge");
  assert.deepEqual(mergeJobLines(["jev-training", "mango-product", "live-arena"], { id: "kestrel-launch", name: "Kestrel launch", state: "Launching Kestrel" }, dir).sort(), ["k1", "k2", "k3"]);
  const v = forYouView(dir);
  assert.deepEqual(v.lines.map(l => l.id), ["kestrel-launch"], "old lines retired");
  assert.equal(v.lines[0].open, 3);
  const hub = await startRemoteHub({ token, port: 0, home: dir, plugins: [forYouHub({ dir })] });
  t.after(() => hub.close());
  const base = `http://127.0.0.1:${hub.port}`;
  const browser = await launch(); t.after(() => browser.close());
  const page = await browser.newPage({ ...devices["iPhone 13"], colorScheme: process.env.PHI_DARK ? "dark" : "light" });
  await page.addInitScript(() => { if (!localStorage.phiFyView) localStorage.phiFyView = "feed"; });
  await page.goto(`${base}/#token=${token}`);
  await page.evaluate(() => document.querySelector("#sessions .row[data-id=phi-foryou]").click());
  const job = page.locator('#forYouPage .tl-group[data-fy-detail="l:kestrel-launch"]');
  await job.waitFor({ timeout: 12000 });
  assert.equal(await page.locator("#forYouPage .tl-post").count(), 1, "the merged job is one post");
  assert.match(await job.locator(".tl-meta").textContent(), /Kestrel launch/);
});

// Regression (brook 11-03): the count showed 12 while the list showed 3. brook 11-09: every open loop is its own
// row ("They should all seen by me"), so the count equals the open loops, same-line ones included.
test("4u count matches the rows the list shows: one per open loop", async t => {
  const dir = await folder(t);
  writeFileSync(join(dir, "inbox.jsonl"), ["a", "b", "c"].map(id => JSON.stringify(item(id, { line: "kestrel" }))).join("\n") + "\n" + JSON.stringify(item("d")) + "\n");
  const hub = await startRemoteHub({ token, port: 0, home: dir, plugins: [forYouHub({ dir })] });
  t.after(() => hub.close());
  // 4u is an ordinary session row (brook 11-23); its count is the row's unread badge.
  await fetch(`http://127.0.0.1:${hub.port}/agent/phi-foryou`, { method: "PUT", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify({ name: "4u", cwd: dir, messages: [] }) });
  const browser = await chromium.launch({ headless: true, ...(process.env.PHI_TEST_BROWSER_PATH ? { executablePath: process.env.PHI_TEST_BROWSER_PATH } : {}) });
  t.after(() => browser.close());
  const page = await browser.newPage({ ...devices["iPhone 13"] });
  await page.goto(`http://127.0.0.1:${hub.port}/#token=${token}`);
  await page.locator("#sessions .row[data-id=phi-foryou] .row-count:not([hidden])").waitFor({ state: "attached" });
  assert.equal(await page.locator("#sessions .row[data-id=phi-foryou] .row-count").textContent(), "4");
});
