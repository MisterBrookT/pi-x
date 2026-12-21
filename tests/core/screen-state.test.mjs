// @area ui-phone @speed pr
// brook 11-10: slow tier only; each width has a 120 s timeout so a hang (seen at iPhone width) fails instead of blocking.
// brook 11-09: "why it moved to here... our page structure not stable... you check it by yourself" and
// "ipad, mac, iphone side'd better share some same status, so that no one drift".
// One screen model; every state combination rendered for the Mac (the real Mac renderers) and on the page at
// iPhone 390, iPad 1180 and monitor 1920: same rows, same order (status, todo, 4u, subagents, input), same text. brook 11-09: the spinner row sits under the chat, above todo.
import test from "node:test";
import { openInspector } from "../helpers/inspector.mjs";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { screenRows, statusPart, todoPart, screenOrder } from "../../plugins/core/screen-state.ts";
await import("../../plugins/foryou/phi-registrations.ts"); // 4u registers its row (brook 12-10 repo split)
const SCREEN_ORDER = screenOrder();
import { shownRow, subagentLine } from "../../plugins/core/subagent-line.ts";
import { renderTodoList } from "../../plugins/todo/todo-list.ts";
import { startRemoteHub } from "../../plugins/remote/hub/remote-hub.ts";

const now = Date.now();
const fy = { count: 2, folded: false, rows: [{ id: "a", kind: "ask", text: "Noel  asks for the CSV", who: "Noel" }, { id: "c", kind: "card", text: "Finish the reimbursement", who: "" }] };
const subs = [shownRow({ agent: "worker", task: "split core", startedAt: now - 60_000, model: "opus 5.5", running: true }, now)];
const todo = todoPart([{ id: 1, text: "ship it", status: "active" }, { id: 2, text: "test it", status: "pending" }]);
const statusFor = (wait, jobs) => [wait ? "Waiting on phi, next check 15:13" : "", jobs ? "1 background job running" : ""].filter(Boolean).join(", ") || undefined;

const grid = [];
for (const busy of [false, true]) for (const wait of [false, true]) for (const jobs of [false, true]) for (const sub of [false, true]) for (const cards of [false, true]) for (const td of [false, true]) for (const talk of [false, true])
	grid.push({ busy, wait, jobs, sub, cards, td, talk });

const partsOf = s => ({ todo: s.td ? todo : undefined, foryou: s.cards ? fy : undefined, status: statusPart(statusFor(s.wait, s.jobs, s.talk), s.busy), subagents: s.sub ? subs : undefined });
/** The Mac's lines for a screen, drawn by the Mac's own renderers, by row. */
const macRows = rows => rows.map(r => [r.kind, r.kind === "todo" ? renderTodoList(r.todo.items, 80).join("\n") : r.kind === "foryou" ? r.foryou.rows.map(x => x.text) : r.kind === "status" ? r.status.text : r.subagents.map(x => subagentLine(x, now))]);

test(`11-09 brook 'our page structure not stable': ${grid.length} states, one model, fixed order`, () => {
	for (const s of grid) {
		const rows = screenRows(partsOf(s)), kinds = rows.map(r => r.kind);
		assert.deepEqual(kinds, SCREEN_ORDER.filter(k => kinds.includes(k)), JSON.stringify(s));
		// brook 11-09: talk mode lives in the bottom footer line, never in the status row above the input; that row is idle only.
		// 11-10 (core step 4e): a busy wait stays in the rows (the working line reads it there); jobs are idle only.
		assert.equal(kinds.includes("status"), s.wait || (!s.busy && s.jobs), "status row: waits, and idle jobs");
		assert.ok(!JSON.stringify(rows).includes("talk mode"), "talk mode is never a screen row");
		const st = rows.find(r => r.kind === "status")?.status;
		if (st) assert.equal(st.spin, s.wait && st.kind === "wait", "only a wait spins");
	}
});

for (const [layout, viewport] of [["iPhone", { width: 390, height: 844 }], ["iPad", { width: 1180, height: 820 }], ["monitor", { width: 1920, height: 1080 }]]) {
	test(`11-09 brook 'no one drift' (${layout}): every state renders the Mac's rows, a wait above the input, the rest in the inspector`, { timeout: 120_000 }, async t => {
		const { chromium } = await import("playwright");
		const d = mkdtempSync(join(tmpdir(), "screen-grid-")), token = "g".repeat(32);
		const hub = await startRemoteHub({ token, port: 0, home: d });
		const browser = await chromium.launch();
		t.after(async () => { await browser.close(); await hub.close(); });
		const base = `http://127.0.0.1:${hub.port}`, h = { authorization: `Bearer ${token}` };
		const page = await browser.newPage({ viewport, hasTouch: layout !== "monitor" });
		const errors = []; page.on("pageerror", e => errors.push(e.message));
		await page.addInitScript(() => { localStorage.phiWs = JSON.stringify({ insp: true }); /* brook 11-26: these rows live in the inspector now */ localStorage.phiRemoteSession = "phi-foryou"; localStorage.phiFyView = "chat"; });
		const put = s => fetch(`${base}/agent/phi-foryou`, { method: "PUT", headers: h, body: JSON.stringify({ name: "4u", named: true, cwd: d, busy: s.busy, messages: [{ id: "m", role: "assistant", text: "Morning" }], screen: screenRows(partsOf(s)), footer: { right: "model", status: statusFor(s.wait, s.jobs, s.talk) } }) });
		await put(grid[0]);
		await page.goto(`${base}/#token=${token}`); await openInspector(page);
		await page.getByText("Morning").waitFor();
		let shot = 0;
		for (const s of grid) {
			if (process.env.GRID_TRACE) console.error(layout, shot, JSON.stringify(s));
			const rows = screenRows(partsOf(s)), want = macRows(rows), key = JSON.stringify(s);
			await put(s);
			await page.waitForFunction(k => window.__lastScreen === k || (window.__lastScreen = null), key, { timeout: 50 }).catch(() => {});
			await page.waitForFunction(n => { const pick = id => id === "phoneWaits" && document.getElementById("inspJobNote")?.textContent && !document.getElementById("inspJobNote").hidden ? document.getElementById("inspJobNote") : id === "phoneWaits" && document.querySelector('#wsStrip [data-insp-go="waits"]') ? document.getElementById("wsStrip") : document.getElementById(id); const ids = { todo: "todoBar", foryou: "liveStrip", status: "phoneWaits", subagents: "helpers" }; return n.every(k => pick(ids[k]).getBoundingClientRect().height > 0) && Object.keys(ids).filter(k => !n.includes(k)).every(k => !(pick(ids[k]).getBoundingClientRect().height > 0)); }, /* brook 11-10: wait for the order the assert wants (busy+wait shows status in #thinking); waiting on rows alone burned 8 s x 32 states = the "hang" */ (o => (s.busy && s.wait && !o.includes("status") ? ["status", ...o] : o))(rows.map(r => r.kind)), { timeout: 8000 }).catch(() => { if (process.env.GRID_TRACE) console.error('WAIT TIMEOUT', layout, key); });
			const got = await page.evaluate(() => {
				/* brook 12-03: a wait rides the one strip (#wsStrip), never the Thinking row. */ const pick = id => id === "phoneWaits" && document.getElementById("inspJobNote")?.textContent && !document.getElementById("inspJobNote").hidden ? document.getElementById("inspJobNote") : id === "phoneWaits" && document.querySelector('#wsStrip [data-insp-go="waits"]') ? document.getElementById("wsStrip") : document.getElementById(id); const ids = [["status", "phoneWaits"], ["todo", "todoBar"], ["foryou", "liveStrip"], ["subagents", "helpers"]];
				const shown = ids.map(([k, id]) => [k, pick(id)]).filter(([, el]) => el.getBoundingClientRect().height > 0)/* brook 11-26: the rows moved to the inspector (sections Helpers, Cron jobs, Todo, 4u); the Mac order is kept as data, not as screen position. */;
				const input = document.getElementById("input").getBoundingClientRect().top;
				return { order: shown.map(([k]) => k), above: shown.every(([k, el]) => k === "status" && el.id !== "inspJobNote" ? el.getBoundingClientRect().bottom <= input + 1 : !!el.closest("#inspector")), text: Object.fromEntries(shown.map(([k, el]) => [k, k === "foryou" ? [...el.querySelectorAll(".fy-row")].map(r => (r.querySelector("p,.sr-t")?.textContent || "").replace(/\s+/g, " ").trim()) : k === "subagents" ? [...el.querySelectorAll(".sa-row")].map(r => r.textContent.replace(/\s+/g, " ").trim()) : k === "status" ? (el.id === "inspJobNote" || el.id === "wsStrip" ? el : el.querySelector(".sr-t, .tl-t")).textContent : el.querySelector("#todoNow").textContent])), spin: (cs => cs.display === "none" || cs.visibility === "hidden" ? "hidden" : "visible")(getComputedStyle(document.querySelector("#phoneWaits .spin"))), thinking: document.querySelector(".thinking,.think-line")?.textContent || "" };
			});
			/* brook 11-09: busy + wait: Pi's Working row (here #thinking) carries the wait, in the status slot. */ const wantOrder = rows.map(r => r.kind); if (s.busy && s.wait && !wantOrder.includes("status")) wantOrder.unshift("status");
			assert.deepEqual(got.order, wantOrder, `order ${key}`);
			assert.ok(got.above, `above the input ${key}`);
			for (const [k, w] of want) {
				if (k === "status" && (s.busy || s.wait)) continue; // a wait is split into strip parts (tests/remote/web/flow-workspace.test.mjs)
				// brook 11-17 ("the spinner not the same"): phone helper rows lead with the Mac glyph (spinner frame or ✓/✗/■),
				// checked in subagent-rows-one-check.test.mjs; here only the line text after it is compared.
				const sp = v => (Array.isArray(v) ? v : [v]).map(x => String(x).replace(/\s+/g, " ").trim().replace(k === "subagents" ? /^[\u2800-\u28ff✓✗■] / : /^$/, "").replace(/\d+m\d+s|\d+s/, "T"));
				if (k === "todo") assert.equal(got.text.todo, rows.find(r => r.kind === "todo").todo.now, key);
				else assert.deepEqual(sp(got.text[k]), sp(w), `${k} ${key}`);
			}
			/* brook 11-09 20:05: a non-spinning status takes no spinner width (display:none), so hidden means display none or visibility hidden. */
			if (rows.some(r => r.kind === "status") && !s.wait) assert.equal(got.spin, "hidden", `jobs alone do not spin ${key}`);
			if ([5, 77].includes(shot++)) await page.screenshot({ path: `.shots/screen-${layout}-${shot}.png` });
		}
		assert.deepEqual(errors, []);
	});
}
