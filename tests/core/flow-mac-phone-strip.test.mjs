// @area ui-mac @speed commit
// brook 12-03: "on the Mac terminal the working spinner line still shows wait info ('Waiting on phi (Math bug on the
// phone/iPad page (brook)…)'). The Mac must match the phone: the spinner shows only Pi's own text ('Thinking…'), and the
// waits, helpers, check time and 4u count go into one strip line under the messages, separated by spaces only, the same
// content as the phone. Shorten the wait text to just 'waiting on <session>'." Later the same day: "remove the
// 'no question is waiting' row; a waiting question shows in the strip ('1 question'), nothing when there is none."
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";
process.env.PHI_HOME = mkdtempSync(join(tmpdir(), "phi-strip-"));
const jiti = createJiti(import.meta.url);
const { stripText, stripParts, setStripPart } = await jiti.import("../../plugins/core/strip-line.ts");
const W = await jiti.import("../../plugins/chat/waiting.ts");
const { statusRowText } = await jiti.import("../../plugins/footer/status-text.ts");
const { default: strip36d } = await jiti.import("../../plugins/remote/web/features/workspace/js/36d-strip.ts");

const waits = { waits: [W.sentNote({ waits: [], notices: [] }, { to: "phi", at: 0, message: "Math bug on the phone/iPad page (brook). Please fix." }, true).waits[0]], notices: [] };

test("the wait is just 'waiting on <session>': the message is never quoted", () => {
	assert.equal(W.waitingLines(waits), "phi");
	assert.equal(stripText({ status: "Waiting on learn (PR #97 is rebased (x)), check 14:36" }), "waiting on learn  check 14:36");
});

test("one strip line: helpers, question, waits, check, jobs, 4u; spaces only; empty when nothing", () => {
	const status = statusRowText(new Map([["phi-chat-waits", W.waitingLines(waits)], ["phi-background", "1 job running"], ["phi-check-time", "check 14:36"]]));
	assert.equal(stripText({ helpers: 2, questions: 1, status, jobs: 1, extra: [["foryou", "13 4u"]] }), "2 helpers  1 question  waiting on phi  check 14:36  1 job  13 4u");
	assert.equal(stripText({}), "", "no question, nothing: no row");
	assert.doesNotMatch(stripText({ helpers: 1, status, extra: [["foryou", "2 4u"]] }), /[·,(]/);
});

test("the phone page embeds the very same function (one source)", () => {
	assert.ok(strip36d.includes("function stripParts(n)"), "36d-strip embeds core stripParts");
	assert.ok(strip36d.includes("wsWorkLine(c){return stripParts(wsCounts(c))}"));
	assert.ok(stripParts.toString().length > 100);
});

test("Mac: the working message is never set to a wait, helper count or check; the strip row says them", async () => {
	const { default: footer } = await jiti.import("../../plugins/footer/index.ts");
	const handlers = new Map(); let widget; const msgs = [];
	const statuses = new Map([["phi-chat-waits", W.waitingLines(waits)], ["phi-check-time", "check 14:36"]]);
	const pi = { events: { on: (n, f) => handlers.set(n, f), emit: (n, d) => handlers.get(n)?.(d) }, on: (n, f) => handlers.set("pi:" + n, f), registerCommand() {}, registerShortcut() {}, registerTool() {}, registerFlag() {}, getFlag() {}, appendEntry() {}, sendMessage() {} };
	footer(pi);
	const ctx = { hasUI: true, cwd: "/tmp", sessionManager: { getSessionId: () => "s", getSessionFile: () => undefined, getEntries: () => [], getLeafId: () => null }, ui: { setFooter: f => f({ requestRender() {} }, { fg: (_c, t) => t }, { getExtensionStatuses: () => statuses, onBranchChange: () => () => {}, getGitBranch: () => null }), setWidget: (k, f) => { if (k === "phi-status") widget = f; }, setStatus() {}, setWorkingMessage: m => msgs.push(m) }, getContextUsage: () => undefined };
	await handlers.get("pi:session_start")?.({}, ctx);
	setStripPart("foryou", ["foryou", "3 4u"]); // brook 12-10 repo split PR 2: 4u registers its strip part
	await handlers.get("pi:agent_start")?.({}, ctx);
	const row = widget({ requestRender() {} }, { fg: (_c, t) => t });
	assert.deepEqual(row.render(200), ["waiting on phi  check 14:36  3 4u"], "same text as the phone strip, no spinner glyph while working");
	for (const m of msgs) assert.ok(m === undefined || !/wait|helper|check \d/i.test(m), `working message: ${m}`);
	row.dispose?.(); setStripPart("foryou", null);
});
