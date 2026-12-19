// @area 4u @speed pr
// brook 2026-12-19 (via tools): "4u on the New page /v2/ ... 'Do it', reply and the detail page rely on the old page's
// composer, so on /v2/ the cards only filter and Close. Make Do it and reply work on /v2/ ... The detail page: open it in
// the v2 inspector ... Narrow panel: at the inspector's default 188 px width the cards are cramped (titles wrap word by
// word) ... no big avatar column, title on full width, actions in one row, label line truncates."
// Rule: at 402 and 1920, Do it on a post sends one message to the item's area meta session (a fake session on the hub),
// a reply typed on the post's own page (opened in the inspector) reaches it with his words, and at 188 px a card has no
// avatar column, a normal title takes at most 3 lines, Do it and Close sit on one row. Shots: ~/.phi/shots/v2-4u/act-*.png.
import "../helpers/hermetic.mjs";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { newPage, useBrowser } from "../helpers/browser.mjs";

const dir = mkdtempSync(join(tmpdir(), "phi-v2-4u-act-"));
process.env.PHI_HOME = dir;
process.env.STATE_EVENTS = join(dir, "events");
const db = await import("../../plugins/foryou/db.ts");
const { startRemoteHub } = await import("../../plugins/remote/hub/remote-hub.ts");
const { forYouHub } = await import("../../plugins/foryou/hub.ts");
const { groupsHub } = await import("../../plugins/remote/hub/groups.ts");

const token = "a".repeat(32), browser = useBrowser(), shots = join(userInfo().homedir, ".phi/shots/v2-4u");
mkdirSync(shots, { recursive: true });
const H = { authorization: `Bearer ${token}` };
let hub, base;
test.before(async () => {
	hub = await startRemoteHub({ token, port: 0, transports: [], termSocket: join(dir, "term.sock"), plugins: [forYouHub({ dir: join(dir, "fy"), start: async () => {}, parents: () => ({}) }), groupsHub({ runsDir: join(dir, "runs"), tickMs: 100 })] });
	base = `http://127.0.0.1:${hub.port}`;
	// The fake session: a meta session named after the items' source, so 4u routes their prompts to it (route.ts).
	await fetch(`${base}/agent/s-meta`, { method: "PUT", headers: H, body: JSON.stringify({ name: "gmail", cwd: "/w", role: "meta", busy: false, messages: [] }) });
});
test.after(async () => { await fetch(`${base}/api/term/quit`, { method: "POST", headers: H }).catch(() => {}); await hub.close(); });
const prompts = async () => (await (await fetch(`${base}/agent/s-meta/next?wait=0`, { headers: H })).json()).prompts.map(p => typeof p === "string" ? p : p.text);

for (const [device, viewport] of [["iphone", { width: 402, height: 874 }], ["monitor", { width: 1920, height: 1080 }]]) {
	test(`${device}: /v2/ 4u Do it and reply reach the area's session; cards fit the 188 px inspector`, async t => {
		const fy = join(dir, "fy"); mkdirSync(join(fy, "memory"), { recursive: true });
		const doIt = db.insertItem({ title: `Review the ICLR rebuttal draft before Friday ${device}`, source: "Gmail", sourceKey: `gmail:a-${device}` }, fy, { kind: "direct-prompt" }).id;
		const reply = db.insertItem({ title: `Answer Oak about the dataset license ${device}`, source: "Gmail", sourceKey: `gmail:b-${device}` }, fy, { kind: "direct-prompt" }).id;
		const page = await newPage(t, { viewport, hasTouch: true }), errors = [], posts = [];
		page.on("pageerror", e => errors.push(e.message));
		page.on("request", r => { if (r.method() === "POST" && r.url().includes("/api/foryou/")) posts.push([new URL(r.url()).pathname, r.postDataJSON()]); });
		await page.goto(`${base}/v2/#token=${token}`);
		await page.waitForFunction(() => document.body.dataset.ready === "1", null, { timeout: 20000 });
		await page.evaluate(() => fyShow("4u"));
		const post = id => page.locator(`#dbody .tl-post[data-fy="${id}"]`);
		await post(doIt).waitFor({ timeout: 8000 });

		// The narrow panel (the inspector's default 188 px on the monitor): full-width title, one action row, no avatar.
		const fit = await post(doIt).evaluate(p => { const tt = p.querySelector(".tl-title"), lh = parseFloat(getComputedStyle(tt).lineHeight), acts = [...p.querySelectorAll(".tl-acts > *")].map(b => b.getBoundingClientRect().top), meta = p.querySelector(".tl-meta");
			return { panel: document.getElementById("details").getBoundingClientRect().width, lines: Math.round(tt.getBoundingClientRect().height / lh), avatar: p.querySelector(".tl-av")?.offsetWidth ?? 0, oneRow: acts.length === 2 && Math.abs(acts[0] - acts[1]) < 2, titleW: tt.getBoundingClientRect().width, postW: p.getBoundingClientRect().width, metaOver: meta.scrollWidth > meta.clientWidth ? getComputedStyle(meta).textOverflow : "fits", metaH: meta.getBoundingClientRect().height, metaLh: parseFloat(getComputedStyle(meta).lineHeight) || 16 }; });
		if (device === "monitor") assert.equal(Math.round(fit.panel), 188, "the inspector's default width");
		assert.equal(fit.avatar, 0, "no avatar column");
		assert.ok(fit.lines <= 3, `a normal title takes at most 3 lines, got ${fit.lines}`);
		assert.ok(fit.titleW >= fit.postW - 24, `the title takes the card's width (${fit.titleW} of ${fit.postW})`);
		assert.ok(fit.oneRow, "Do it and Close on one row");
		assert.ok(fit.metaOver === "fits" || fit.metaOver === "ellipsis", "the label line truncates");
		assert.ok(fit.metaH < fit.metaLh * 1.6, "the label line is one line");

		// Do it: one message to the meta session; the post says On it.
		await post(doIt).locator("[data-fy-do]").click();
		await post(doIt).locator(".tl-doing").waitFor({ timeout: 5000 });
		const sent = posts.find(([p]) => p === "/api/foryou/batch");
		assert.ok(sent, JSON.stringify(posts)); assert.deepEqual(sent[1].items, [{ id: doIt, kind: "card" }]);
		let got = await prompts();
		assert.equal(got.length, 1); assert.match(got[0], new RegExp(`item ${doIt}`)); assert.match(got[0], /brook tapped Do on all of them/);
		await page.screenshot({ path: join(shots, `act-${viewport.width}.png`) });

		// Reply: the title opens the post's own page in the inspector; his words reach the session.
		await post(reply).locator(".tl-title").click();
		const box = page.locator(`#dbody .fd .tl-reply[data-fy="${reply}"]`);
		await box.waitFor({ timeout: 5000 });
		await box.locator("textarea").fill("tell him yes, CC-BY is fine");
		// The inspector's 5 s refresh leaves a reply being typed alone: focus and text stay.
		await page.evaluate(() => detailsRefresh());
		assert.ok(await box.locator("textarea").evaluate(t => document.activeElement === t && t.value === "tell him yes, CC-BY is fine"), "the refresh keeps the reply's focus and text");
		await box.locator("[data-fy-comment]").click();
		await page.waitForFunction(() => /Sent to gmail/.test(document.getElementById("note").textContent));
		got = await prompts();
		assert.equal(got.length, 1); assert.match(got[0], new RegExp(`item ${reply}`)); assert.match(got[0], /tell him yes, CC-BY is fine/);
		await page.locator("#dbody [data-fy-back]").click();
		await post(reply).waitFor({ timeout: 5000 });
		assert.deepEqual(errors, []);
	});
}
