// @area 4u @speed pr
import { fyItems, fyStatus, fyClose, fyAdd, fySeed } from "../helpers/fy-db.mjs";
import test from "node:test";
import { forYouHub, forYouRelayAllowed } from "../../plugins/foryou/hub.ts";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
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
  fySeed(dir, [item("a"), item("b")].map(x => JSON.stringify(x)).join("\n") + "\n");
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

test("hub: × on a card (answer no) closes it silently: nothing reaches the 4u chat, no new tab", async t => {
  const dir = await folder(t);
  fySeed(dir, [item("a")].map(x => JSON.stringify(x)).join("\n") + "\n");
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
  fySeed(dir, [item("a1"), item("b2", { title: "Noel backtest" })].map(x => JSON.stringify(x)).join("\n") + "\n");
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

test("4u at work: one steady status line (doing, waiting on, cards); no tool rows, no lines box", async t => {
  const dir = await folder(t);
  writeFileSync(join(dir, "lines.json"), JSON.stringify([{ id: "bench", name: "News bench", state: "s", updated: "x" }]));
  fySeed(dir, JSON.stringify(item("q1")) + "\n");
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

test("judge prompt: a question @-addressed to someone else is theirs; already-tracked work updates its line instead of a new loop", async () => {
  const { judgePrompt } = await import("../../plugins/foryou/proactive.ts");
  const p = judgePrompt({ me: "brook", memory: "", source: { name: "g", kind: "feishu" }, context: [], fresh: [], pending: [], now: "x" });
  assert.match(p, /@mentions someone else[\s\S]*that question is\s+theirs/);
  assert.match(p, /already tracked or already done[\s\S]*do not create a new loop/);
});

// Regression (brook 11-03): the count showed 12 while the list showed 3. brook 11-09: every open loop is its own
// row ("They should all seen by me"), so the count equals the open loops, same-line ones included.
test("4u count matches the rows the list shows: one per open loop", async t => {
  const dir = await folder(t);
  fySeed(dir, ["a", "b", "c"].map(id => JSON.stringify(item(id, { line: "kestrel" }))).join("\n") + "\n" + JSON.stringify(item("d")) + "\n");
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
