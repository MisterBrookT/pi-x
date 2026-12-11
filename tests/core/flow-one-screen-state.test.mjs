// @area ui-phone @speed pr
// @passes-on-base brook 12-03 strip wording update (waits drop the quoted message, Mac row = phone strip); the failing-first check is tests/core/flow-mac-phone-strip.test.mjs
// brook 11-09, "one screen state": "ipad, mac, iphone side'd better share some same status, so that no one drift".
// One screen model is built on the Mac (plugins/core/screen-state.ts) and every screen only draws it: for one core-built
// model, the Mac 4u strip lines are the phone strip's text, the Mac todo widget's current line is the phone todo line,
// and the phone's 4u badge is foryou.count. The page has no fallback of its own (one case per layout).
// brook 11-10 ("one 4u list on Mac and phone ... one badge source", 3f7827d): the badge shows on every session, so it
// reads the hub's 4u payload (`macStrip`, the same foryou model: plugins/foryou/hub.ts shownStrip), not the open
// session's screen rows. This case hands the page that payload; foryou-one-strip.test.mjs checks the hub ships it.
import test from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { startRemoteHub } from "../../plugins/remote/hub/remote-hub.ts";
import { screenRows, todoPart } from "../../plugins/core/screen-state.ts";
import "../../plugins/foryou/registrations.ts"; // 4u registers its row (brook 12-10 repo split)
import { stripPartLines } from "../../plugins/foryou/for-you-list.ts";
import { renderTodoList } from "../../plugins/todo/todo-list.ts";

const foryou = { count: 3, folded: false, rows: [
	{ id: "a", kind: "ask", text: "Reply to Sam about the lease, urgent", who: "Sam", urgent: true },
	{ id: "b", kind: "loop", text: "Pick a date for the dentist", who: "" },
	{ id: "c", kind: "loop", text: "Check the relay deploy", who: "" },
] };
const todo = todoPart([{ id: 1, text: "Write the test", status: "done" }, { id: 2, text: "Remove the fallbacks", status: "active" }, { id: 3, text: "Ship it", status: "pending" }]);
const screen = screenRows({ foryou, todo });

for (const [layout, viewport] of [["iPhone", { width: 390, height: 844 }], ["iPad", { width: 1180, height: 820 }], ["monitor", { width: 1920, height: 1080 }]]) {
	test(`one screen state (${layout} ${viewport.width}): Mac 4u strip == phone strip, Mac todo == phone todo line, badge == foryou.count`, async t => {
		const token = "s".repeat(32), hub = await startRemoteHub({ token, port: 0 }), browser = await chromium.launch();
		t.after(async () => { await browser.close(); await hub.close(); });
		const base = `http://127.0.0.1:${hub.port}`;
		await fetch(`${base}/agent/phi-foryou`, { method: "PUT", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify({ name: "4u", cwd: "/tmp", busy: false, screen, messages: [{ id: "u1", role: "user", text: "screen fixture" }] }) });
		const page = await (await browser.newContext({ viewport, hasTouch: layout !== "monitor" })).newPage();
		await page.addInitScript(() => { localStorage.phiRemoteSession = "phi-foryou"; localStorage.phiFyChat = "1"; });
		await page.goto(`${base}/#token=${token}`); await page.getByText("screen fixture").waitFor();
		await page.waitForTimeout(400);

		const mac = foryou.rows.map(r => r.text); assert.deepEqual(stripPartLines(foryou), ["4u 3"], "brook 12-13: the Mac at rest is one line");
		const phone = await page.$$eval("#liveStrip .sr-t", els => els.map(e => e.textContent));
		assert.deepEqual(phone, mac, "phone strip rows are the Mac strip lines");

		const macTodo = renderTodoList(todo.items, 200), active = macTodo.find(l => l.startsWith("> "));
		assert.equal(active, `> 2 ${await page.locator("#todoNow").textContent()}`, "phone todo line is the Mac's current todo");
		assert.equal(await page.locator("#todoCount").textContent(), `${todo.done}/${todo.total}`);

		await page.evaluate(m => { forYou.macStrip = m; renderList(); }, foryou);
		assert.equal(await page.locator("#sessions .row[data-id=phi-foryou] .row-count").textContent(), String(foryou.count), "4u badge is foryou.count");
	});
}

// Step 2 (decided 11-10, one wording from core/live-line.ts): the Working line is the screen model's `working` part.
// The Mac's Pi Working row, the phone's #thinking row, the sidebar .row-live and the hub's `live` all show its text as given.
const W = await import("../../plugins/chat/waiting.ts");
const { liveSession } = await import("../../plugins/core/live-session.ts");
const { statusRowText } = await import("../../plugins/footer/status-text.ts");
const { statusPart } = await import("../../plugins/core/screen-state.ts");
const waitNote = { waits: W.sentNote({ waits: [], notices: [] }, { to: "phi", at: 0, message: "x" }, true).waits.map(({ check: _, ...x }) => x), notices: [] };
/** One session the way the Mac builds it: statuses -> status row -> screen model -> live session (with its working part). */
const session = (busy, statuses) => { const status = statusRowText(statuses); return liveSession({ busy, screen: screenRows({ status: statusPart(status, busy) }), footer: status ? { status } : {}, subagents: [] }); };
const LIVE = { think: session(true, new Map()), wait: session(true, new Map([["phi-chat-waits", W.waitingLines(waitNote)]])) };
// brook 12-03: the spinner keeps Pi's own text; a wait never reaches it (it rides the strip).
const LIVE_WANT = { think: "Thinking...", wait: "Thinking..." };

/** The text the Mac's footer plugin hands Pi's Working row while a turn runs, for these statuses. */
async function macWorkingRow(statuses) {
	const { createJiti } = await import("jiti");
	const { default: footer } = await createJiti(import.meta.url).import("../../plugins/footer/index.ts");
	const handlers = new Map(); let widget, msg;
	const pi = { events: { on: (n, f) => handlers.set(n, f), emit: (n, d) => handlers.get(n)?.(d) }, on: (n, f) => handlers.set("pi:" + n, f), registerCommand() {}, registerShortcut() {}, registerTool() {}, registerFlag() {}, getFlag() {}, appendEntry() {}, sendMessage() {} };
	footer(pi);
	const ctx = { hasUI: true, cwd: "/tmp", sessionManager: { getSessionId: () => "s", getSessionFile: () => undefined, getEntries: () => [], getLeafId: () => null }, ui: { setFooter: f => f({ requestRender() {} }, { fg: (_c, t) => t }, { getExtensionStatuses: () => statuses, onBranchChange: () => () => {}, getGitBranch: () => null }), setWidget: (k, f) => { if (k === "phi-status") widget = f; }, setStatus() {}, setWorkingMessage: m => { msg = m; } }, getContextUsage: () => undefined, model: undefined };
	await handlers.get("pi:session_start")?.({}, ctx);
	handlers.get("pi:agent_start")?.({}, ctx);
	const row = widget({ requestRender() {} }, { fg: (_c, t) => t }); row.render(80); row.dispose?.();
	return msg;
}

for (const [layout, viewport] of [["iPhone", { width: 390, height: 844 }], ["iPad", { width: 1180, height: 820 }], ["monitor", { width: 1920, height: 1080 }]]) {
	test(`one Working line (${layout} ${viewport.width}): Mac Working row == phone #thinking == sidebar .row-live == hub live`, async t => {
		const token = "w".repeat(32), hub = await startRemoteHub({ token, port: 0 }), browser = await chromium.launch();
		t.after(async () => { await browser.close(); await hub.close(); });
		const base = `http://127.0.0.1:${hub.port}`, auth = { authorization: `Bearer ${token}` };
		for (const [id, s] of Object.entries(LIVE)) await fetch(`${base}/agent/${id}`, { method: "PUT", headers: auth, body: JSON.stringify({ name: `s-${id}`, cwd: "/tmp", messages: [{ id: "1", role: "assistant", text: `hello ${id}` }], ...s }) });
		const list = await (await fetch(`${base}/api/sessions`, { headers: auth })).json();
		const page = await (await browser.newContext({ viewport, hasTouch: layout !== "monitor" })).newPage();
		await page.goto(`${base}/#token=${token}`);
		for (const [id, want] of Object.entries(LIVE_WANT)) {
			const s = LIVE[id];
			assert.equal(s.screen.find(r => r.kind === "working").working.text, want, `${id}: the working part`);
			assert.equal(await macWorkingRow(id === "wait" ? new Map([["phi-chat-waits", W.waitingLines(waitNote)]]) : new Map()), undefined, `${id}: Mac Working row keeps Pi's own text (never set)`);
			assert.equal(list.find(x => x.id === id)?.live, id === "wait" ? "Waiting on phi" : want, `${id}: hub live (the lists say what it does)`);
			await page.locator(`#sessions .row[data-id="${id}"]`).waitFor({ state: "attached" });
			assert.equal(await page.locator(`#sessions .row[data-id="${id}"] .state.working`).count(), 1, `${id}: sidebar spinner symbol (brook 11-09: not text)`);
			await page.evaluate(k => document.querySelector(`#sessions .row[data-id="${k}"]`).click(), id);
			await page.getByText(`hello ${id}`).first().waitFor();
			await page.waitForTimeout(300);
			assert.equal(await page.locator("#thinking .tl-t").textContent(), want, `${id}: phone Thinking row`);
		}
	});
}
