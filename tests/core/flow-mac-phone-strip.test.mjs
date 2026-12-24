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
import { withPhiHost } from "../footer/phi-host.mjs";
process.env.PHI_HOME = mkdtempSync(join(tmpdir(), "phi-strip-"));
const jiti = createJiti(import.meta.url);
const { stripText, stripParts, setStripPart } = await jiti.import("../../plugins/shared/strip-line.ts");
const phone = await jiti.import("../../plugins/core/strip-line.ts"); // the copy Phi's page embeds
const { statusRowText } = await jiti.import("../../plugins/footer/status-text.ts");
const { default: strip36d } = await jiti.import("../../plugins/remote/web/features/workspace/js/36d-strip.ts");

test("a wait status is just 'waiting on <session>': the message is never quoted", () => {
	assert.equal(stripText({ status: "Waiting on learn (PR #97 is rebased (x)), check 14:36" }), "waiting on learn  check 14:36");
});

test("one strip line: helpers, question, check, jobs, 4u; spaces only; empty when nothing", () => {
	const status = statusRowText(new Map([["phi-background", "1 job running"], ["phi-check-time", "check 14:36"]]));
	assert.equal(stripText({ helpers: 2, questions: 1, status, jobs: 1, extra: [["foryou", "13 4u"]] }), "2 helpers  1 question  check 14:36  1 job  13 4u");
	assert.equal(stripText({}), "", "no question, nothing: no row");
	assert.doesNotMatch(stripText({ helpers: 1, status, extra: [["foryou", "2 4u"]] }), /[·,(]/);
});

test("the phone page's strip says the same as the Mac strip", () => {
	const status = "Waiting on phi (PR 1), 1 background job running, next check 14:36";
	for (const n of [{}, { status }, { helpers: 1, questions: 1, jobs: 1, status }, { helpers: 2, questions: 3, jobs: 4, status, extra: [["foryou", "2 4u"]], todo: { done: 1, total: 3 } }])
		assert.deepEqual(stripParts(n), phone.stripParts(n));
	assert.ok(strip36d.includes("function stripParts(n)"), "36d-strip embeds core stripParts");
	assert.ok(strip36d.includes("wsWorkLine(c){return stripParts(wsCounts(c))}"));
});

test("Mac: the working message is never set to a wait, helper count or check; the strip row says them", async () => {
	const { default: footer } = await jiti.import("../../plugins/footer/index.ts");
	const handlers = new Map(); let widget; const msgs = [];
	const statuses = new Map([["phi-background", "1 job running"], ["phi-check-time", "check 14:36"]]);
	const pi = { events: { on: (n, f) => handlers.set(n, f), emit: (n, d) => handlers.get(n)?.(d) }, on: (n, f) => handlers.set("pi:" + n, f), registerCommand() {}, registerShortcut() {}, registerTool() {}, registerFlag() {}, getFlag() {}, appendEntry() {}, sendMessage() {} };
	withPhiHost(pi); footer(pi);
	const ctx = { hasUI: true, cwd: "/tmp", sessionManager: { getSessionId: () => "s", getSessionFile: () => undefined, getEntries: () => [], getLeafId: () => null }, ui: { setFooter: f => f({ requestRender() {} }, { fg: (_c, t) => t }, { getExtensionStatuses: () => statuses, onBranchChange: () => () => {}, getGitBranch: () => null }), setWidget: (k, f) => { if (k === "phi-status") widget = f; }, setStatus() {}, setWorkingMessage: m => msgs.push(m) }, getContextUsage: () => undefined };
	await handlers.get("pi:session_start")?.({}, ctx);
	setStripPart("foryou", ["foryou", "3 4u"]); // brook 12-10 repo split PR 2: 4u registers its strip part
	await handlers.get("pi:agent_start")?.({}, ctx);
	const row = widget({ requestRender() {} }, { fg: (_c, t) => t });
	assert.deepEqual(row.render(200), ["check 14:36  3 4u"], "same text as the phone strip, no spinner glyph while working");
	for (const m of msgs) assert.ok(m === undefined || !/wait|helper|check \d/i.test(m), `working message: ${m}`);
	row.dispose?.(); setStripPart("foryou", null);
});
