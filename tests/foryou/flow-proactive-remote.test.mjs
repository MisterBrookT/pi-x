// @area 4u @speed pr
// @passes-on-base repo split 1b: the test-only feed view (fyChat=false) is gone, rewritten to the real 4u chat; the failing-first check is tests/remote/web/flow-base-no-4u.test.mjs
import { fyItems, fySeed } from "../helpers/fy-db.mjs";
import test from "node:test";
import { forYouHub, forYouRelayAllowed } from "../../plugins/foryou/hub.ts";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, devices } from "playwright";
import { startRemoteHub } from "../../plugins/remote/hub/remote-hub.ts";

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

test("relay lets the phone use 4u, and nothing broader", () => {
  assert.ok(forYouRelayAllowed("/api/foryou", "GET"));
  assert.ok(!forYouRelayAllowed("/api/foryou/abc_1/act", "POST"), "no act route since the 11-10 flat rewrite");
  assert.ok(forYouRelayAllowed("/api/foryou/abc_1/dismiss", "POST"));
  assert.ok(!forYouRelayAllowed("/api/foryou/abc/delete", "POST"));
  assert.ok(!forYouRelayAllowed("/api/foryou/../x/act", "POST"));
});

test("hub: × on a card (answer no) closes it silently: nothing reaches any session, no new tab", async t => {
  const dir = await folder(t);
  fySeed(dir, [item("a")].map(x => JSON.stringify(x)).join("\n") + "\n");
  const hub = await startRemoteHub({ token, port: 0, home: dir, plugins: [forYouHub({ dir })] });
  t.after(() => hub.close());
  const base = `http://127.0.0.1:${hub.port}`;
  const auth = { authorization: `Bearer ${token}`, "content-type": "application/json" };
  await fetch(`${base}/agent/s1`, { method: "PUT", headers: auth, body: JSON.stringify({ name: "phi", cwd: dir, busy: false, messages: [] }) });
  /* brook 11-09: x closes silently: nothing reaches the 4u chat. */
  assert.equal((await fetch(`${base}/api/foryou/a/card`, { method: "POST", headers: auth, body: JSON.stringify({ answer: "no" }) })).status, 200);
  const quiet = await (await fetch(`${base}/agent/s1/next?wait=0`, { headers: auth })).json();
  assert.ok(!JSON.stringify(quiet).includes("[decision]"), "no message for x");
  assert.equal(fyItems(dir).find(i => i.id === "a").status, "dismissed");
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

