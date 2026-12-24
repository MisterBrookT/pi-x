// @area chat @speed pr
// @passes-on-base only the /rc call and option names changed for phi-rc transports (tests/remote/transports/index.test.mjs carries the rule)
// brook 11-17: "it rendered. But just after some action like quit and reopen or reconnects. It's gone. It's called
// inconsistent problem." A pending question is session state: every snapshot carries it while the picker is open (also
// after an extension /reload, a hub restart, a page reload), the hub counts it as waiting, and phone Stop cancels it
// like Esc on the Mac.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import { tempKnobsHome } from "../helpers/knobs-file.mjs";
tempKnobsHome();
const { markBrookMessage } = await import("../../plugins/shared/presence.ts");
markBrookMessage(Date.now());
import registerRemote from "../../plugins/remote/index.ts";
import { startRemoteHub } from "../../plugins/remote/hub/remote-hub.ts"; import { readRemoteToken } from "../../plugins/core/hub-paths.ts";
import { askQuestion } from "../../plugins/shared/ask-question.ts";
import { openQuestions } from "../../plugins/shared/open-questions.ts";
import { piSession, say } from "../helpers/pi-session.mjs";
import { flat } from "../helpers/session-read.mjs";

const plain = { fg: (_c, t) => t, bold: t => t };
const Q = { question: "Ship it now?", options: [{ label: "Ship" }, { label: "Wait" }] };

async function asking(t) {
	const dir = await mkdtemp(join(tmpdir(), "phi-q-pending-"));
	t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }));
	const tokenPath = join(dir, "token"), token = await readRemoteToken(tokenPath);
	let hub = await startRemoteHub({ token, port: 0 });
	const port = hub.port;
	t.after(() => hub.close());
	let bus, pickerCtx;
	const h = await piSession(t, () => say("ok"), { tools: [], extensions: [pi => { bus = pi.events; pi.on("session_start", (_e, c) => { pickerCtx = c; }); }, pi => registerRemote(pi, { port, tokenPath, transports: [] })] });
	await h.session.prompt("/rc");
	const id = h.session.sessionManager.getSessionId();
	const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
	const base = `http://127.0.0.1:${port}`;
	// A real picker: ui.custom stays open until done() (an answer, a cancel or Esc).
	let picker;
	const ctx = { mode: "tui", sessionManager: h.session.sessionManager, ui: { custom: f => new Promise(res => { picker = f({ requestRender() {} }, plain, {}, res); }) } };
	const asked = askQuestion(bus, "q-pending", Q, ctx, null);
	const get = async () => (await fetch(`${base}/api/sessions/${id}?after=0&all=1`, { headers })).json().then(flat);
	const list = async () => (await (await fetch(`${base}/api/sessions`, { headers })).json()).find(s => s.id === id);
	const until = async (ok, what) => { for (let i = 0; i < 200; i++) { if (await ok()) return; await new Promise(r => setTimeout(r, 25)); } assert.fail(what); };
	return { h, id, base, headers, token, asked, get, list, until, picker: () => picker, port, restartHub: async () => { await hub.close(); hub = await startRemoteHub({ token, port }); } };
}

test("the pending question is in every snapshot, counts as waiting, and survives a hub restart and an extension reload", async t => {
	const s = await asking(t);
	await s.until(async () => (await s.get()).question?.id === "q-pending", "question reaches the hub");
	const row = await s.list();
	assert.equal(row.asks, "Ship it now?", "the session list carries the question (4u points at it, brook 11-17)");
	assert.ok(row.waiting >= 1, `hub waiting counts the question: ${row.waiting}`);
	// Hub restart (phone reconnects to a fresh hub): the session pushes again with the question.
	await s.restartHub();
	await s.until(async () => (await s.get().catch(() => ({}))).question?.id === "q-pending", "question back after a hub restart");
	// Extension /reload: the remote plugin is re-created while the picker stays open.
	await s.h.session.reload();
	await s.until(async () => (await s.get().catch(() => ({}))).question?.id === "q-pending", "question back after /reload");
	// Answered from the phone: the picker gets it and the card goes away.
	assert.equal((await fetch(`${s.base}/api/sessions/${s.id}/action`, { method: "POST", headers: s.headers, body: JSON.stringify({ action: "answer", value: "Ship" }) })).status, 202);
	assert.equal((await s.asked).result?.answer, "Ship");
	await s.until(async () => !(await s.get()).question, "card gone once answered");
	assert.equal((await s.list()).waiting, 0);
});

test("phone Stop cancels a pending question like Esc", async t => {
	const s = await asking(t);
	await s.until(async () => (await s.get()).question?.id === "q-pending", "question reaches the hub");
	assert.equal((await fetch(`${s.base}/api/sessions/${s.id}/abort`, { method: "POST", headers: s.headers, body: "{}" })).status, 202);
	const { result } = await s.asked;
	assert.equal(result, null, "cancelled");
	assert.equal(openQuestions(s.id).length, 0);
	await s.until(async () => !(await s.get()).question, "card gone after Stop");
});

for (const [layout, viewport] of [["iPhone", { width: 402, height: 874 }], ["iPad", { width: 1180, height: 820 }]]) for (const sid of ["s1", "phi-foryou"]) {
	test(`phone card (${layout}, ${sid}): shows, survives a page reload and a hub reconnect, disappears once answered`, async t => {
		const token = "q".repeat(32);
		let hub = await startRemoteHub({ token, port: 0 });
		const port = hub.port, base = `http://127.0.0.1:${port}`, h = { authorization: `Bearer ${token}` };
		const browser = await chromium.launch();
		t.after(async () => { await browser.close(); await hub.close(); });
		const question = { id: "q1", question: "Ship it now?", options: [{ label: "Ship" }, { label: "Wait" }] };
		const put = b => fetch(`${base}/agent/${sid}`, { method: "PUT", headers: h, body: JSON.stringify({ name: "work", named: true, cwd: "/tmp", busy: true, messages: [{ id: "u", role: "user", text: "go" }], ...b }) });
		await put({ question });
		const page = await browser.newPage({ viewport, hasTouch: true });
		// Reopen lands in whatever view he left 4u in; the card must show in the feed view too.
		await page.addInitScript(id => { localStorage.phiRemoteSession = id; localStorage.phiFyView = "feed"; }, sid);
		await page.goto(`${base}/#token=${token}`);
		const card = page.locator('[data-ask="q1"]');
		await card.waitFor({ timeout: 8000 });
		await page.reload();
		await card.waitFor({ timeout: 8000 });
		// Hub restart: the session pushes again; the page reconnects and still shows it.
		await hub.close(); hub = await startRemoteHub({ token, port });
		await page.locator("#connection.offline").waitFor({ state: "attached", timeout: 8000 });
		await put({ question });
		await page.locator("#connection:not(.offline)").waitFor({ state: "attached", timeout: 15000 });
		await card.waitFor({ timeout: 8000 });
		await page.screenshot({ path: `.shots/question-pending-${sid}-${layout}.png` });
		await put({});
		await card.waitFor({ state: "detached", timeout: 8000 });
	});
}

test("a forced (reload.afterDeploy now) code reload waits while a question is open: it would cancel it", async () => {
	const { createAutoReload } = await import("../../plugins/remote/session/remote-autoreload.ts");
	let v = "a", open = true, fired = 0;
	const r = createAutoReload({ version: () => v, ready: () => false, reload: () => fired++, log: () => {}, checkMs: 0, stableMs: 0, mode: () => "now", hold: () => open });
	v = "b"; r.tick(1); r.tick(2); r.tick(3);
	assert.equal(fired, 0);
	open = false; r.tick(4);
	assert.equal(fired, 1);
});
