// @area ui-phone @speed pr
// @passes-on-base only expected sizes changed (one font size, brook 12-04); flow-theme.test.mjs carries the rule
import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { chromium } from "playwright";
import { remoteIconSvg } from "../../../plugins/remote/web/remote-web.ts";
import { remoteAppHtml } from "../../../plugins/remote/web/build.ts";

const serve = () => new Promise(resolve => { const server = createServer((req, res) => { res.setHeader("content-type", "text/html"); res.end(req.url === "/" ? remoteAppHtml : ""); }); server.listen(0, "127.0.0.1", () => resolve(server)); });

// Issue my-agent-config#165 (2026-12-26): "post page: every comment has a face ... 0 !== 2". Pi-x #108 took the stored history off
// the items (no stored item had any), so the comment on a post is what brook just answered. This goes through the real reply.
test("post page: brook's reply shows as his comment with his face, Pi's notes never show, and the work is one progress card that opens the session", async () => {
  const server = await serve(); const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    const r = await page.evaluate(async () => {
      const sent = [];
      window.fetch = async (path, o) => { if (String(path).includes("/api/foryou/batch")) sent.push(JSON.parse(o.body)); return new Response(JSON.stringify({ sent: 1, to: "mango" }), { status: 200, headers: { "content-type": "application/json" } }); };
      sessions = [{ id: "s1", name: "mango", busy: true }];
      const item = { id: "a1", session: "s1", status: "pending", title: "Send the curves", at: new Date().toISOString(), who: { name: "Noel", source: "feishu" }, note: "internal note one" };
      forYou = { lines: [], pending: [item], onit: [], cards: [] };
      const detail = () => { fyDetail = "i:a1"; fyDetailWas = false; return fyDetailHtml(() => "the list, not the post"); };
      const before = detail();
      await fyAct("a1", { text: "use the v2 numbers" });
      return { before, after: detail(), feed: tlFeed([]), sent };
    });
    assert.deepEqual(r.sent, [{ items: [{ id: "a1", kind: "card" }], text: "use the v2 numbers" }], "the reply was sent once");
    const progress = async () => {
      const prog = page.locator(".tl-prog");
      assert.equal(await prog.count(), 1, "one progress card");
      assert.equal(await prog.getAttribute("data-fy-open"), "s1", "tap opens the owner session");
      assert.match(await prog.innerText(), /mango Working/);
      assert.doesNotMatch(await page.locator("#x").innerText(), /internal note/);
    };
    await page.setContent(`<div id="x">${r.before}</div>`);
    assert.equal(await page.locator(".tl-comment").count(), 0, "no comment before he answers");
    await progress();
    for (const [where, html] of [["post page", r.after], ["feed", r.feed]]) {
      await page.setContent(`<div id="x">${html}</div>`);
      assert.equal(await page.locator(".tl-thread .tl-comment").count(), 1, `${where}: only brook's comment`);
      assert.equal(await page.locator(".tl-thread .tl-comment .tl-mav").count(), 1, `${where}: the comment has an avatar`);
      assert.match(await page.locator(".tl-c-you .tl-mav img").getAttribute("data-tl-img"), /name=me/, `${where}: brook's own photo`);
      assert.match(await page.locator(".tl-c-you").innerText(), /You[\s\S]*use the v2 numbers/, `${where}: his words`);
      await progress();
    }
  } finally { await browser.close(); server.close(); }
});

test("regression: a 4u post never repeats its title as the grey line under it", async () => {
  const server = await serve(); const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    const [full, feed] = await page.evaluate(() => {
      const i = { id: "k", title: "Quinn: send her the doc", action: "Quinn: send her the doc", why: "Quinn: send her the doc", at: new Date().toISOString(), source: "Feishu" };
      return [tlPost(i, [], "full"), tlPost(i, [])];
    });
    assert.doesNotMatch(full, /tl-ctx/); assert.doesNotMatch(feed, /tl-ctx/);
  } finally { await browser.close(); server.close(); }
});

test("regression: on a post page, comments and 'Also' rows use the full width (a 4px edge, not the 51px gutter)", async () => {
  const server = await serve(); const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    const m = await page.evaluate(() => { const d = document.createElement("div"); d.className = "fd"; d.innerHTML = '<div class="tl-thread"></div><div class="tl-subs"></div>'; document.body.append(d); return [...d.children].map(x => getComputedStyle(x).marginLeft); });
    assert.deepEqual(m, ["4px", "4px"]);
  } finally { await browser.close(); server.close(); }
});

test("regression: a job's page puts the newest message first (by its own time, not Pi's last note) and draws no side lines", async () => {
  const server = await serve(); const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    const r = await page.evaluate(() => {
      const ago = h => new Date(Date.now() - h * 3600e3).toISOString();
      forYou = { lines: [{ id: "k", name: "Kestrel" }], pending: [
        { id: "old", line: "k", title: "Old doc", at: ago(72), latest: { at: ago(0.1), text: "Pi touched it" } },
        { id: "new", line: "k", title: "New ask", at: ago(1) }] };
      fyDetail = "l:k"; fyDetailWas = false; current = { id: "phi-foryou", messages: [] };
      const d = document.createElement("div"); d.innerHTML = fyDetailHtml(true); document.body.append(d);
      const lines = [...d.querySelectorAll(".tl-comment,.tl-sub")].map(x => getComputedStyle(x).borderLeftWidth);
      return { first: d.querySelector(".tl-title").textContent, lines };
    });
    assert.equal(r.first, "New ask");
    assert.ok(r.lines.every(w => w === "0px"), "no vertical lines");
  } finally { await browser.close(); server.close(); }
});

test("regression: a face that failed to load over a bad network is fetched again, not left as initials; a real 'no picture' is not retried", async () => {
  const server = await serve(); const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    const r = await page.evaluate(async () => {
      const calls = {}; let net = "down";
      const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
      const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
      window.fetch = async path => { calls[path] = (calls[path] || 0) + 1;
        if (atob(path.split("/").pop().replace(/-/g, "+").replace(/_/g, "/")).includes("Nobody")) return json(404, { error: "no picture" });
        if (net === "down") throw TypeError("Load failed");
        return json(200, { mimeType: "image/png", data: png }); };
      document.body.insertAdjacentHTML("beforeend", tlImg("name=Oak&source=feishu", "tl-photo") + tlImg("name=Nobody", "tl-photo"));
      const [Oak, nobody] = document.querySelectorAll("img.tl-photo");
      const until = async (cond, ms) => { for (const end = Date.now() + ms; !cond() && Date.now() < end;) await new Promise(r => setTimeout(r, 25)); };
      tlLoadImages(); await until(() => Object.keys(calls).length >= 2, 5000); await new Promise(r => setTimeout(r, 0));
      const before = Oak.hidden; net = "up";
      await until(() => !Oak.hidden, 15000); // the retry comes by itself; wait for the photo, not a fixed time
      return { before, after: Oak.hidden, src: Oak.src.startsWith("data:image/png"), nobodyCalls: Object.entries(calls).filter(([k]) => atob(k.split("/").pop().replace(/-/g, "+").replace(/_/g, "/")).includes("Nobody"))[0][1], nobodyHidden: nobody.hidden };
    });
    assert.equal(r.before, true, "offline: initials for now");
    assert.equal(r.after, false, "network back: the photo shows");
    assert.ok(r.src);
    assert.equal(r.nobodyCalls, 1, "no photo = asked once");
    assert.equal(r.nobodyHidden, true);
  } finally { await browser.close(); server.close(); }
});

test("regression: a face, once loaded, is kept on the phone and shows on the next visit without the network", async () => {
  const server = await serve(); const browser = await chromium.launch();
  try {
    const ctx = await browser.newContext(); const page = await ctx.newPage();
    const url = `http://127.0.0.1:${server.address().port}/`;
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
    const load = async online => page.evaluate(async ({ online, png }) => {
      window.fetch = async () => { if (!online) throw TypeError("Load failed"); return new Response(JSON.stringify({ mimeType: "image/png", data: png }), { status: 200 }); };
      document.body.insertAdjacentHTML("beforeend", tlImg("name=Oak&source=feishu", "tl-photo"));
      tlLoadImages();
      for (const end = Date.now() + 5000; document.querySelector("img.tl-photo").hidden && Date.now() < end;) await new Promise(r => setTimeout(r, 25));
      return !document.querySelector("img.tl-photo").hidden;
    }, { online, png });
    await page.goto(url); assert.equal(await load(true), true, "first visit, online");
    await page.reload(); assert.equal(await load(false), true, "next visit, offline: still the photo");
  } finally { await browser.close(); server.close(); }
});

// Rule (docs/design.md before 11-09): the avatar is the person who needs brook (real photo, else initials); Pi's own work uses the π mark.
test("rule: every person-led card in the feed shows that person's face, never the job icon (design.md: the avatar is the person who needs brook)", async () => {
  const server = await serve(); const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    const bad = await page.evaluate(() => {
      const ago = h => new Date(Date.now() - h * 3600e3).toISOString();
      const P = (id, line, h, who) => ({ id, line, title: id, at: ago(h), source: "Feishu", ...(who ? { who: { name: who, source: "feishu" } } : {}) });
      forYou = { lines: [{ id: "k", name: "Kestrel", avatar: "rocket" }, { id: "b", name: "Bench", avatar: "owl" }],
        pending: [P("a", "k", 1, "Oak"), P("c", "k", 3, "Quinn"), P("d", "b", 2, "孙丽61"), P("e", "b", 4), P("f", null, 5, "Quinn")], cards: [] };
      fyLine = "all"; const d = document.createElement("div"); d.innerHTML = tlFeed([]);
      return [...d.querySelectorAll(".tl-post")].map(card => {
        const id = card.dataset.fy || card.dataset.fyDetail; const lead = card.querySelector(".tl-meta b")?.textContent;
        const img = card.querySelector(".tl-av img.tl-photo")?.dataset.tlImg || ""; const pi = !!card.querySelector(".tl-av.pi");
        const ok = lead === "Pi" ? pi : img.includes("name=" + encodeURIComponent(lead));
        return ok ? null : `${id}: lead ${lead}, face ${img || (pi ? "π" : card.querySelector(".fj-av") ? "job icon" : "none")}`;
      }).filter(Boolean);
    });
    assert.deepEqual(bad, []);
  } finally { await browser.close(); server.close(); }
});

// Rule (docs/design.md before 11-09): one loop = one top-level post, side by side like tweets; never nest loops of the same line.
test("feed: one item = one post, newest first, never grouped by job; each job has a stable colour dot on its tag and chip", async () => {
  const server = await serve(); const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    const r = await page.evaluate(() => {
      const ago = h => new Date(Date.now() - h * 3600e3).toISOString();
      const P = (id, line, h, due) => ({ id, line, title: id, at: ago(h), source: "Feishu", who: { name: "N" + id, source: "feishu" }, ...(due ? { due } : {}) });
      forYou = { lines: [{ id: "k", name: "Kestrel launch", kind: "launch" }, { id: "b", name: "Benchmark", kind: "research" }],
        pending: [P("old", "k", 9, "2020-01-01"), P("new", "k", 1), P("mid", "b", 3), P("x", "k", 5)], cards: [] };
      fyLine = "all"; const d = document.createElement("div"); d.innerHTML = tlFeed([]);
      const dot = el => el.querySelector(".tl-dot")?.style.background;
      return { ids: [...d.querySelectorAll(".tl-post")].map(e => e.dataset.fy), groups: d.querySelectorAll(".tl-group").length,
        kTag: [...d.querySelectorAll('.tl-post')].filter(e => /Kestrel/.test(e.textContent)).map(e => dot(e.querySelector(".tl-line"))),
        kChip: dot(d.querySelector('[data-tl-line="launch"]')), bChip: dot(d.querySelector('[data-tl-line="research"]')), chips: [...d.querySelectorAll('.tl-chip')].map(c => c.textContent) };
    });
    assert.deepEqual(r.ids, ["new", "mid", "x", "old"], "newest first; a due date does not jump the queue");
    assert.equal(r.groups, 0);
    assert.equal(new Set(r.kTag).size, 1); assert.equal(r.kTag[0], r.kChip, "tag and chip share the job's colour");
    assert.notEqual(r.kChip, r.bChip);
    assert.deepEqual(r.chips, ["All", "Research", "Launch"], "chips are the fixed categories, not one per project");
  } finally { await browser.close(); server.close(); }
});

// Was four actions (Do it, Later, Done, Discuss); superseded by b0538cd (brook 11-09: "no later... do it or delete it") and the x/close rule (cd56da2, 7cd9439).
test("regression: every post has the same two actions, Do it and Close, whether or not the item has its own choices", async () => {
  const server = await serve(); const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    const rows = await page.evaluate(() => {
      const ago = h => new Date(Date.now() - h * 3600e3).toISOString();
      forYou = { lines: [], pending: [
        { id: "plain", title: "no choices", at: ago(1), source: "Pi" },
        { id: "due", title: "has due", at: ago(2), source: "Pi", due: "2099-01-01" },
        { id: "btn", title: "has button", at: ago(3), source: "Pi", button: "Sign up" }], cards: [{ id: "btn", choices: [{ label: "Send as is", run: "here" }] }] };
      fyLine = "all"; const d = document.createElement("div"); d.innerHTML = tlFeed(forYou.cards);
      return [...d.querySelectorAll(".tl-post")].map(p => [...p.querySelectorAll(".tl-acts button")].map(b => b.textContent.trim()));
    });
    for (const r of rows) assert.deepEqual(r, ["Do it", "Close"]);
  } finally { await browser.close(); server.close(); }
});
