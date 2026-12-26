// @area chat @speed commit
// phi 2026-12-26: 4u was opened after 12 days and took 10 messages from 12-14 as new work: the text said only [chat from "x"].
// Mail that waited over an hour says when it was sent; when all waiting mail is over a day old, it is shown without a turn.
import assert from "node:assert/strict";
import test from "node:test";
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";
process.env.PHI_HOME = mkdtempSync(join(tmpdir(), "chat-old-home-"));
const jiti = createJiti(import.meta.url);
const { default: registerChat, format } = await jiti.import("../../plugins/chat/index.ts", {});
const { kvSet } = await jiti.import("../../plugins/shared/phidb.ts");
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR, TURN = { triggerTurn: true, deliverAs: "steer" };
const pad = n => String(n).padStart(2, "0");
const day = at => { const d = new Date(at); return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`; };

/** Opens session "desk4" with this mail in its inbox and these messages kept from before; returns what it was sent. */
function open(t, mail, kept = []) {
	const root = mkdtempSync(join(tmpdir(), "chat-old-")), inbox = join(root, "desk4", "inbox"), sid = `old-${Math.random()}`;
	process.env.PHI_CHAT_DIR = root; t.after(() => { delete process.env.PHI_CHAT_DIR; });
	mkdirSync(inbox, { recursive: true });
	mail.forEach((n, i) => writeFileSync(join(inbox, `${n.at}-${i}.json`), JSON.stringify({ id: `m${i}`, logged: true, ...n })));
	if (kept.length) kvSet(`kept:${sid}`, kept);
	const on = {}, bus = {}, got = [], entries = [];
	const events = { on: (e, f) => { (bus[e] ??= []).push(f); }, emit: (e, x) => { for (const f of bus[e] ?? []) f(x); } };
	registerChat({ events, on: (e, f) => { (on[e] ??= []).push(f); }, registerTool() {}, registerMessageRenderer() {}, getSessionName: () => "desk4",
		sendMessage: (m, o) => { got.push({ text: m.content, o, details: m.details }); entries.push({ type: "custom_message", ...m }); } });
	const ctx = { cwd: "/w/desk4", hasUI: true, sessionManager: { getSessionId: () => sid, getEntries: () => entries, getSessionFile: () => undefined }, ui: { setStatus() {} } };
	for (const f of on.session_start) f({}, ctx);
	t.after(() => { for (const f of on.session_shutdown) f({}, ctx); });
	return { got, left: () => readdirSync(inbox).length };
}

test("mail that is 12 days old carries its date and age, and starts no turn", t => {
	const at = Date.now() - 12 * DAY - HOUR, r = open(t, [{ from: "mleval", text: "ask: rerun?", at }, { from: "ml", text: "fyi: x", at: at + MIN }]);
	assert.equal(r.got[0].text, `[chat from "mleval", sent ${day(at)}, 12 days ago]\n\nask: rerun?\n\n(reply: chat send to="mleval")`);
	assert.equal(r.got.length, 2);
	for (const g of r.got) assert.deepEqual(g.o, { triggerTurn: false });
	assert.equal(r.got[0].details.at, at, "the hourly lost-message check finds it by its send time");
	assert.equal(r.left(), 0);
});

test("one newer message among old ones starts a turn; each old one still has its date", t => {
	const now = Date.now(), r = open(t, [{ from: "a", text: "old", at: now - 3 * DAY }, { from: "b", text: "new", at: now - MIN }]);
	assert.match(r.got[0].text, /^\[chat from "a", sent \d\d-\d\d \d\d:\d\d, 3 days ago\]/);
	assert.match(r.got[1].text, /^\[chat from "b"\]\n/);
	for (const g of r.got) assert.deepEqual(g.o, TURN);
});

test("over an hour: dated, and it still starts a turn; under an hour: as before", t => {
	const now = Date.now(), r = open(t, [{ from: "a", text: "x", at: now - 90 * MIN }, { from: "a", text: "y", at: now - 50 * MIN }]);
	assert.match(r.got[0].text, /, 1 hour ago\]/);
	assert.match(r.got[1].text, /^\[chat from "a"\]\n/);
	for (const g of r.got) assert.deepEqual(g.o, TURN);
});

test("a message kept from before the session closed is dated too, and starts no turn when it is all old", t => {
	const at = Date.now() - 5 * DAY, m = { customType: "phi-chat", display: true, content: '[chat from "a"]\n\nz\n\n(reply: chat send to="a")', details: { id: "k1", kept: "k1", from: "a", text: "z", at } };
	const r = open(t, [], [{ id: "k1", m, o: TURN }]);
	assert.match(r.got[0].text, /^\[chat from "a", sent [\d-]+ [\d:]+, 5 days ago\]/);
	assert.deepEqual(r.got[0].o, { triggerTurn: false });
});

test("a kept job result still starts its turn next to an old message", t => {
	const at = Date.now() - 5 * DAY, r = open(t, [], [
		{ id: "k1", m: { customType: "phi-chat", content: "c", display: true, details: { kept: "k1", from: "a", text: "z", at } }, o: TURN },
		{ id: "k2", m: { customType: "phi-background", content: "Job 1: completed", display: true, details: { kept: "k2" } }, o: { triggerTurn: true, deliverAs: "followUp" } }]);
	assert.deepEqual(r.got.map(g => g.o.triggerTurn), [true, true]);
	assert.equal(r.got[1].text, "Job 1: completed");
});

test("the card on the Mac shows when old mail was sent; new mail shows only the sender", async () => {
	const { initTheme } = await import("@earendil-works/pi-coding-agent"); initTheme?.("dark");
	let render; registerChat({ events: { on() {}, emit() {} }, on() {}, registerTool() {}, registerMessageRenderer: (k, f) => { if (k === "phi-chat") render = f; }, sendMessage() {}, getSessionName: () => "x" });
	const theme = { fg: (_c, s) => s, bg: (_c, s) => s, bold: s => s };
	const card = at => { const n = { from: "ml", text: "hello", at }; return render({ details: n, content: format(n) }, { expanded: false }, theme).render(80).join("\n"); };
	assert.match(card(Date.now() - 12 * DAY), /ml  sent \d\d-\d\d \d\d:\d\d, 12 days ago/);
	assert.doesNotMatch(card(Date.now()), /sent|ago/);
});
