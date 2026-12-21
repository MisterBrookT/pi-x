// @area 4u @speed pr
// @passes-on-base setup only: an unused empty inbox.jsonl is no longer written (old-file migration deleted)
// brook 11-09: "ipad side, you could see the inconsistency. currently we do have 3 4u items, right? it only showed 2 cards.
// while not showing them default. they fold into '2 cards' right now, that is bad. also, the worker in the ipad not same on
// mac... the page structure, this detail, should aligned. add tests".
// One state, rendered by the Mac code (forYouLines, the pi-subagents widget) and by the phone page at each layout:
// same 4u count, rows and text, open by default, same subagent lines, same order around the input.
import { openInspector } from "../helpers/inspector.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";
import { addLive } from "../helpers/fy-live.mjs";
import { addItem } from "../../plugins/foryou/items.ts";
import { forYouLines, forYouRows, forYouStrip, readFolded } from "../../plugins/foryou/for-you-list.ts";
import { forYouHub } from "../../plugins/foryou/hub.ts";
import "../../plugins/foryou/phi-registrations.ts";
import { setScreenPart, screenRows, todoPart } from "../../plugins/core/screen-state.ts";
import { startRemoteHub } from "../../plugins/remote/hub/remote-hub.ts";
import { currentSubagentRows, subagentLine } from "../../plugins/core/subagent-line.ts";
// brook 2026-11-22 (/strip): these rules describe the full strip; lean (the default) folds it to one line each.
{ const { createJiti: cj } = await import("jiti"); (await cj(import.meta.url).import("../../plugins/shared/strip-registry.ts")).applyStripPreset("full", false); }

const { renderWidget } = await import("../../plugins/subagents/subagent-widget.ts"); // Phi draws the lines since pi-subagents 0.87
const theme = { fg: (_c, s) => s, bold: s => s };
const now = Date.now();
const job = (id, agent, task, model, ago) => ({ asyncId: id, asyncDir: `/tmp/${id}`, status: "running", mode: "single", agents: [agent], stepsTotal: 1, startedAt: now - ago, updatedAt: now, steps: [{ agent, status: "running", label: task, model, startedAt: now - ago }] });

function state() {
	const d = mkdtempSync(join(tmpdir(), "fy-parity-")); mkdirSync(join(d, "memory")); 	addLive(d, { source: "WeChat: Noel", sourceKey: "wechat:k", who: "Noel", why: "Noel asks for the CSV" });
	addItem({ text: "Finish the reimbursement Monday", source: "Feishu: Chen Kai" }, d, undefined, { kind: "direct-prompt" });
	addItem({ text: "Weekly review: 3 forwarded, 1 dropped", source: "4u", sourceKey: "foryou:filter-review" }, d, undefined, { kind: "direct-prompt" });
	// The Mac subagent widget, drawn once: it publishes its rows for the phone.
	let factory; const rows = process.stdout.rows; process.stdout.rows = 60;
	renderWidget({ hasUI: true, ui: { setWidget: (_k, v) => { factory = v; }, getToolsExpanded: () => false } }, [job("a1", "worker", "split mlkit core", "anthropic/claude-opus-5-5", 476_000), job("a2", "scout", "map the relay", "openai/gpt-6.1-sol", 12_000)], setScreenPart);
	/* A stub tui and dispose (11-12 hang: tui=undefined left the 80 ms spinner timer throwing forever). */
	const w = factory({ requestRender() {} }, theme), macSub = w.render(100).map(l => l.trim().replace(/^\S+\s+/, "")); w.dispose?.();
	process.stdout.rows = rows;
	return { d, macSub, sub: currentSubagentRows() };
}

// Rule (brook, AGENTS.md before 11-09): every user-visible change must reach the iPhone too: the phone page shows and does the same as the Mac,
// through the relay, tested in the phone browser test. Proactive rule: one list, shown everywhere (Mac, iPhone, @ in Pi).
test("11-09 brook 'we do have 3 4u items, it only showed 2 cards': one strip model, the Mac's count and rows", { timeout: 20_000 }, () => {
	const { d, macSub, sub } = state();
	const strip = forYouStrip(d), mac = forYouLines(forYouRows(d));
	assert.equal(strip.count, 3, "ask + two cards");
	assert.deepEqual(mac, ["4u 3"], "brook 12-13: the Mac at rest is one line");
	const pop = forYouLines(forYouRows(d), strip.rows[0].id).slice(0, 3).map(l => l.slice(3));
	assert.deepEqual(strip.rows.map(r => `${r.from}  ${r.text}`), pop, "phone rows carry the Mac popup's label and text, in Mac order");
	assert.equal(strip.folded, false, "open by default");
	assert.deepEqual(macSub, ["worker  split mlkit core  7m56s  opus 5.5", "scout  map the relay  12s  gpt-6.1-sol"]);
	assert.deepEqual(sub.map(r => subagentLine(r, now)), macSub, "the phone's subagent text is the Mac widget's text");
});

for (const [layout, viewport] of [["iPhone", { width: 402, height: 874 }], ["iPad", { width: 1180, height: 820 }], ["monitor", { width: 1920, height: 1080 }]]) {
	// Rule (brook, AGENTS.md before 11-09): every phone-page change works in all three layouts brook uses: iPhone ~402px,
	// iPad ~1180px, iPad with an external monitor 1920px+; one case per layout.
	test(`11-09 brook 'the page structure, this detail, should aligned' (${layout}): same 4u rows open, same subagent lines, Mac rows in the inspector, counts above the input`, { timeout: 60_000 }, async t => {
		const { chromium } = await import("playwright");
		const { d, macSub, sub } = state();
		const token = "p".repeat(32), hub = await startRemoteHub({ token, port: 0, home: d, plugins: [forYouHub({ dir: d, start: async () => {} })] });
		const browser = await chromium.launch();
		t.after(async () => { await browser.close(); await hub.close(); });
		const base = `http://127.0.0.1:${hub.port}`;
		await fetch(`${base}/agent/phi-foryou`, { method: "PUT", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify({ name: "4u", named: true, cwd: d, busy: false, messages: [{ id: "m", role: "assistant", text: "Morning" }], screen: screenRows({ todo: todoPart([{ id: "1", text: "ship parity", status: "active" }]), foryou: forYouStrip(d), subagents: sub }) }) });
		const page = await browser.newPage({ viewport, hasTouch: layout !== "monitor" });
		const errors = []; page.on("pageerror", e => errors.push(e.message));
		await page.addInitScript(() => { localStorage.phiWs = JSON.stringify({ insp: true }); /* brook 11-26: these rows live in the inspector now */ localStorage.phiRemoteSession = "phi-foryou"; localStorage.phiFyView = "chat"; localStorage.phiLiveFold = "1"; });
		await page.goto(`${base}/#token=${token}`); await openInspector(page);
		const rows = page.locator("#liveStrip .fy-row");
		await rows.nth(2).waitFor({ timeout: 12000 });
		const head = page.locator("#liveStrip [data-lv-fold]");
		if (layout === "monitor") assert.equal(await head.count(), 0, "brook 12-13: no fold or count under the inspector's 4u header on the monitor");
		else { assert.match((await head.textContent()).trim(), /^4u 3$/, "the Mac count, not '2 cards'");
		assert.equal(await head.getAttribute("aria-expanded"), "true", "open by default (an old phone-only fold no longer hides it)"); }
		// brook 12-10 (#4): the phone row leads with its source label (fromLabel), then the Mac line text.
		assert.deepEqual((await rows.allTextContents()).map(s => s.replace(/(Do|×|Decide)+$/, "").trim()), forYouStrip(d).rows.map(r => `${r.from ?? ""}${r.text}`));
		await page.locator("#helpers .sa-row").nth(1).waitFor();
		// brook 11-17 ("the spinner not the same"): each phone row leads with the Mac glyph (spinner frame or ✓/✗/■);
		// the glyph is checked in subagent-rows-one-check.test.mjs, the line text after it here.
		const saText = (await page.locator("#helpers .sa-row").allTextContents()).map(s => s.replace(/\s+/g, " ").trim().replace(/^[\u2800-\u28ff✓✗■] /, ""));
		assert.deepEqual(saText.map(s => s.replace(/\d+m\d+s|\d+s/, "T")), macSub.map(s => s.replace(/\s+/g, " ").replace(/\d+m\d+s|\d+s/, "T")));
		// Order: todo, 4u, status, subagents, input.
		const ys = await page.evaluate(() => ["todoBar", "liveStrip", "phoneWaits", "helpers", "input"].map(id => { const r = document.getElementById(id).getBoundingClientRect(); return [id, r.top, r.height]; }));
		// brook 11-26: todo, 4u and helper rows moved to the inspector (sections in that order: Helpers, Cron jobs, Todo, 4u);
		// above the input only the counts line stays.
		assert.ok(await page.evaluate(() => ["todoBar", "liveStrip", "helpers"].every(id => document.getElementById(id).closest("#inspector"))), JSON.stringify(ys));
		assert.ok(await page.isVisible("#wsStrip"), "the counts line above the input");
		await page.screenshot({ path: `.shots/parity-${layout}.png` });
		if (layout === "monitor") { assert.deepEqual(errors, []); return; } // brook 12-13: the monitor inspector never folds
		// brook 11-20: the fold is no longer a shared marker file; the Mac's fold reaches the phone through its snapshot.
		const { setFolded } = await import("../../plugins/foryou/for-you-list.ts"); setFolded(true); t.after(() => setFolded(false)); /* in-process state */
		// Like the real Mac: the fold changed the strip, so its snapshot is re-sent (the last one still said open).
		await fetch(`${base}/agent/phi-foryou`, { method: "PUT", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify({ name: "4u", named: true, cwd: d, busy: false, messages: [{ id: "m", role: "assistant", text: "Morning" }], screen: screenRows({ todo: todoPart([{ id: "1", text: "ship parity", status: "active" }]), foryou: forYouStrip(d), subagents: sub }) }) });
		await page.waitForFunction(() => !document.querySelector("#liveStrip .fy-row"));
		assert.deepEqual(errors, []);
	});
}
