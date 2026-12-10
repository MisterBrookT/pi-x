// @area ui-mac @speed pr
// @passes-on-base brook 12-03 strip wording update (waits drop the quoted message, Mac row = phone strip); the failing-first check is tests/core/flow-mac-phone-strip.test.mjs
// brook 11-09: "can we solve this inconsistency?" At one moment 4u's spinner said "Waiting on phi, crew-website (...)"
// though both had ended their turns without replying, and Otty's sidebar said "2 workers running" for phi while the hub's
// /api/sessions gave phi no live line at all. Rule: one state per session. The LiveSession is built once
// (core/live-session.ts) from the same inputs and read through liveLine (core/live-line.ts) by the spinner row, the hub's
// /api/sessions `live`, the web session list (.row-live) and Otty's OSC 7501. A wait whose receiver ended its turn
// without replying is no longer "Waiting on X" but the notice "X stopped without replying"; the receiver exiting closes it.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";
import { chromium } from "playwright";
import { formatProgramStatus } from "@earendil-works/pi-tui";
process.env.PHI_HOME = mkdtempSync(join(tmpdir(), "phi-one-live-")); // default knobs, no machine cache line
const jiti = createJiti(import.meta.url);
const W = await jiti.import("../../plugins/chat/waiting.ts");
const { statusRowText } = await jiti.import("../../plugins/footer/status-text.ts");
const { screenRows, statusPart } = await jiti.import("../../plugins/core/screen-state.ts");
const { liveActivity } = await jiti.import("../../plugins/core/live-line.ts");
const { liveSession } = await jiti.import("../../plugins/core/live-session.ts");
const { ownProgramStatus } = await jiti.import("../../plugins/terminal-support/program-status.ts");
const { startRemoteHub } = await jiti.import("../../plugins/remote/hub/remote-hub.ts");

const M = 60_000, worker = { agent: "worker", task: "split core.py", startedAt: 0, running: true };
// The check time is dropped so the row reads as a fixed string (chat-simple.test.mjs covers the schedule).
const noCheck = w => ({ ...w, waits: w.waits.map(({ check: _, ...x }) => x) });
const sent = noCheck(W.sentNote({ waits: [], notices: [] }, { to: "phi", at: 0, message: "spinner fix" }, true));
const busyPeer = W.tick(sent, new Map([["phi", "busy"]]), M);
const stoppedPeer = W.tick(W.tick(busyPeer, new Map([["phi", "idle"]]), 2 * M), new Map([["phi", "idle"]]), 2 * M + W.IDLE_GRACE_MS);
const exitedPeer = W.tick(W.tick(stoppedPeer, new Map(), 5 * M), new Map(), 5 * M + W.GONE_GRACE_MS);

/** One session's inputs, the way the plugins publish them: chat statuses -> footer status row -> screen model. */
function inputs({ busy = false, subagents = [], waiting }) {
	const statuses = new Map(Object.entries({ "phi-chat-waits": waiting && W.waitingLines(waiting), "phi-chat-stopped": waiting && W.stoppedText(waiting) }).filter(([, v]) => v));
	const status = statusRowText(statuses);
	return liveSession({ busy, screen: screenRows({ status: statusPart(status, busy), subagents }), footer: status ? { status } : {}, subagents });
}
const STEPS = [
	["busy", inputs({ busy: true }), "Thinking...", undefined],
	["worker", inputs({ subagents: [worker] }), "1 worker running", undefined],
	["wait", inputs({ waiting: busyPeer }), "Waiting on phi", "Waiting on phi"],
	["stopped", inputs({ waiting: stoppedPeer }), "", "phi stopped without replying"],
	["exited", inputs({ waiting: exitedPeer }), "", undefined],
];

const osc = s => { const out = []; ownProgramStatus({ setProgramStatus: x => out.push(formatProgramStatus(x)) }).report(s); return out.at(-1); };
const oscText = s => { const m = /:msg=([^\x1b:]+)/.exec(osc(s)); return m ? Buffer.from(m[1], "base64").toString() : ""; };

async function withHub(t) {
	const token = "o".repeat(32), hub = await startRemoteHub({ token, port: 0 });
	t.after(() => hub.close());
	const base = `http://127.0.0.1:${hub.port}`, auth = { authorization: `Bearer ${token}` };
	for (const [id, s] of STEPS) await fetch(`${base}/agent/${id}`, { method: "PUT", headers: auth, body: JSON.stringify({ name: `s-${id}`, cwd: "/tmp", messages: [{ id: "1-1", role: "assistant", text: `hello ${id}` }], ...s }) });
	const list = await (await fetch(`${base}/api/sessions`, { headers: auth })).json();
	return { token, base, live: Object.fromEntries(list.map(s => [s.id, s.live ?? ""])) };
}

test("chat wait: the receiver ending its turn without replying turns 'Waiting on phi' into 'phi stopped without replying'; its exit closes it", () => {
	assert.equal(W.waitingLines(busyPeer), "phi");
	assert.equal(W.waitingLines(stoppedPeer), undefined, "no longer 'Waiting on phi'");
	assert.equal(W.stoppedText(stoppedPeer), "phi stopped without replying");
	assert.equal(stoppedPeer.waits.length, 1, "still open until a reply or the receiver exits");
	assert.equal(W.stoppedText(W.tick(stoppedPeer, new Map([["phi", "busy"]]), 3 * M)), undefined, "busy again: waiting again");
	assert.equal(W.waitingLines(W.tick(stoppedPeer, new Map([["phi", "busy"]]), 3 * M)), "phi");
	assert.deepEqual([exitedPeer.waits, exitedPeer.notices], [[], []], "the receiver exited: the wait is closed, no stale entry");
	assert.equal(W.receivedNote(stoppedPeer, { from: "phi" }).waits.length, 0, "a late reply closes it");
});

test("one state per step: spinner text, Otty OSC 7501 and hub /api/sessions live are equal (busy -> worker -> wait -> stopped -> exited)", async t => {
	const { live } = await withHub(t);
	for (const [id, s, want, row] of STEPS) {
		const spinner = liveActivity(s); // brook 12-03: what the session does (lists, Otty); the spinner itself keeps Pi's text
		assert.equal(spinner, want, `${id}: spinner`);
		assert.equal(oscText(s), spinner, `${id}: Otty`);
		assert.match(osc(s), spinner ? /state=working/ : /state=idle/, `${id}: Otty state`);
		assert.equal(live[id], spinner, `${id}: hub live`);
		assert.equal(s.screen.find(r => r.kind === "status")?.status.text, row, `${id}: status row`);
	}
});

// brook 11-09, sidebar session status: "prefer previous style, not text, just simple symbols. Don't change behavior, cover all
// scenarios, background job and subagent also count as working." The session list row draws the earlier symbol only, no
// live text: the spinner while working (a busy turn, a running background job, a running subagent, a wait), nothing when
// idle or done. Otty's OSC 7501 says state=working for the same cases.
const SYMBOL = [
	["busy-only", { busy: true, screen: [] }, true],
	["job-only", { busy: false, jobs: 1, waiting: 1, screen: [] }, true],
	["subagent-only", { busy: false, screen: [{ kind: "subagents", subagents: [worker] }], subagents: [worker] }, true],
	["idle", { busy: false, screen: [] }, false],
	["done", { busy: false, screen: [], subagents: [{ ...worker, running: false }] }, false],
];

test("Otty OSC 7501: busy only, job only, subagent only are working; idle and done are idle", () => {
	for (const [id, s, working] of SYMBOL) assert.match(osc(s), working ? /state=working/ : /state=idle/, id);
});

for (const viewport of [{ width: 390, height: 844 }, { width: 1180, height: 820 }]) {
	test(`session list: the spinner symbol, no live text (busy, job, subagent, idle, done) (${viewport.width})`, async t => {
		const token = "y".repeat(32), hub = await startRemoteHub({ token, port: 0 }), browser = await chromium.launch();
		t.after(async () => { await browser.close(); await hub.close(); });
		const base = `http://127.0.0.1:${hub.port}`, auth = { authorization: `Bearer ${token}` };
		for (const [id, s] of SYMBOL) await fetch(`${base}/agent/${id}`, { method: "PUT", headers: auth, body: JSON.stringify({ name: `s-${id}`, cwd: "/tmp", messages: [{ id: "1-1", role: "assistant", text: `hello ${id}` }], ...s }) });
		const page = await (await browser.newContext({ viewport, hasTouch: true })).newPage();
		await page.goto(`${base}/#token=${token}`);
		await page.locator('#sessions .row[data-id="done"]').waitFor({ state: "attached" });
		for (const [id, , working] of SYMBOL) {
			const row = page.locator(`#sessions .row[data-id="${id}"]`);
			assert.equal(await row.locator(".state.working svg").count(), working ? 1 : 0, `${id}: spinner`);
			assert.equal(await row.locator(".row-live, .state.waiting").count(), 0, `${id}: no text`);
			assert.doesNotMatch(await row.textContent(), /Thinking|running|\d jobs?\b/, `${id}: no live text`);
		}
	});
}
