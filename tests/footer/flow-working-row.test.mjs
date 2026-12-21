// @area ui-mac @speed commit
// @passes-on-base repo split 3b (2026-12-10): personal-plugin cases moved to phi-personal; the base cases are unchanged
// brook 11-02: one row above the input for jobs and the check time; health and talk in the footer.
import { withPhiHost } from "./phi-host.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
// Own PHI_HOME: keeps the footer independent of the machine's ~/.phi.
process.env.PHI_HOME = mkdtempSync(join(tmpdir(), "phi-footer-"));
const { statusRowText, placed } = await createJiti(import.meta.url).import("../../plugins/footer/status-text.ts");

const m = (o) => new Map(Object.entries(o));
test("the status row: jobs and the one check time; health goes to the footer (brook 11-09)", () => {
	assert.equal(statusRowText(m({ "phi-health": "☾" })), undefined);
	assert.equal(placed(m({ "phi-health": "☾" }), "footer"), "☾");
	assert.equal(statusRowText(m({ "phi-background": "1 job running, look 18:00" })), "1 background job running, next check 18:00");
});

// brook 11-02: the phone's wait line blinked while Pi worked. The footer only paints when idle, so the status row it handed
// to the phone went stale. Since 11-10 (core step 4d) the store is written by a status listener; no query event.
test("the phone's status row is read live from the statuses, not from the last footer paint", async () => {
	const { default: footer } = await createJiti(import.meta.url).import("../../plugins/footer/index.ts");
	const { phoneFooter } = await createJiti(import.meta.url).import("../../plugins/core/screen-state.ts");
	const handlers = new Map(), statuses = new Map();
	const pi = { events: { on: (n, f) => handlers.set(n, f), emit: (n, d) => handlers.get(n)?.(d) }, on: (n, f) => handlers.set("pi:" + n, f), registerCommand() {}, registerShortcut() {}, registerTool() {}, registerFlag() {}, getFlag() {} };
	withPhiHost(pi); footer(pi);
	let footerFactory;
	const ctx = { hasUI: true, cwd: "/tmp", sessionManager: { getSessionId: () => "s", getSessionFile: () => undefined, getLeafId: () => null, getEntries: () => [] }, ui: { setFooter: f => { footerFactory = f; }, setWidget() {}, setStatus() {}, setWorkingMessage() {}, onTerminalInput: () => () => {} }, model: { id: "m" }, getContextUsage: () => undefined };
	await handlers.get("pi:session_start")?.({}, ctx);
	const f = footerFactory({ requestRender() {} }, { fg: (_c, t) => t }, { getExtensionStatuses: () => statuses, onBranchChange: () => () => {}, getGitBranch: () => null });
	const ask = () => phoneFooter().status;
	assert.equal(ask(), undefined);
	statuses.set("phi-background", "1 job running");  // set with no footer paint following
	assert.equal(ask(), "1 background job running");
	statuses.delete("phi-background");
	assert.equal(ask(), undefined);
	f.dispose();
});

// brook 11-03: the footer summed usage over the whole session on every paint. It now adds only new entries; totals stay exact.
test("footer usage totals stay exact as entries are added, and reset when the branch is replaced", async () => {
	const { default: footer } = await createJiti(import.meta.url).import("../../plugins/footer/index.ts");
	const handlers = new Map();
	const pi = { events: { on: (n, f) => handlers.set(n, f), emit: (n, d) => handlers.get(n)?.(d) }, on: (n, f) => handlers.set("pi:" + n, f), registerCommand() {}, registerShortcut() {}, registerTool() {}, registerFlag() {}, getFlag() {}, appendEntry() {}, sendMessage() {} };
	withPhiHost(pi); footer(pi);
	const u = (cost) => ({ type: "message", message: { role: "assistant", usage: { input: 10, output: 0, cacheRead: 30, cacheWrite: 0, cost: { total: cost } } } });
	let entries = [u(1000)], comp;
	const ctx = { hasUI: true, cwd: "/tmp", sessionManager: { getSessionId: () => "s", getSessionFile: () => undefined, getEntries: () => entries, getLeafId: () => entries.at(-1) }, ui: { setFooter: f => { comp = f({ requestRender() {} }, { fg: (_c, t) => t }, { getExtensionStatuses: () => new Map(), onBranchChange: () => () => {}, getGitBranch: () => null }); }, setWidget() {}, setStatus() {}, setWorkingMessage() {}, theme: { fg: (_c, t) => t } }, getContextUsage: () => undefined, model: undefined };
	await handlers.get("pi:session_start")?.({}, ctx);
	const shown = () => comp.render(200).join("\n").replace(/\x1b\]8;;[^\x07]*\x07/g, "");
	const first = shown();
	assert.match(first, /CH 75\.0%/);
	entries = [...entries, { type: "message", message: { role: "assistant", usage: { input: 30, output: 0, cacheRead: 10, cacheWrite: 0, cost: { total: 0 } } } }];
	// brook 11-09: CH is the session average since the last compaction: (30+10)/(40+40).
	assert.match(shown(), /CH 50\.0%/, "the session average after an append");
	entries = [u(0)];
	assert.equal(shown(), first, "a replaced branch recounts from scratch");
});

// brook 11-05: while Working, a block of blank rows sat between Pi's Working line and the 4u strip. Pi already puts a
// spacer above the widgets; our status row added another blank line on top. While working the row is empty: 0 rows.
test("idle with nothing to say and while working, the status row renders no lines (Pi's Working row says it all; no blank gap above the strip)", async () => {
	const { default: footer } = await createJiti(import.meta.url).import("../../plugins/footer/index.ts");
	const handlers = new Map(), statuses = new Map([["phi-background", "1 job running"], ["phi-check-time", "check 18:00"]]);
	const pi = { events: { on: (n, f) => handlers.set(n, f), emit: (n, d) => handlers.get(n)?.(d) }, on: (n, f) => handlers.set("pi:" + n, f), registerCommand() {}, registerShortcut() {}, registerTool() {}, registerFlag() {}, getFlag() {}, getThinkingLevel: () => "low" };
	withPhiHost(pi); footer(pi);
	let widget;
	const ctx = { hasUI: true, cwd: "/tmp", sessionManager: { getSessionId: () => "s", getSessionFile: () => undefined, getEntries: () => [], getLeafId: () => null }, ui: { setFooter: f => { f({ requestRender() {} }, { fg: (_c, t) => t }, { getExtensionStatuses: () => statuses, onBranchChange: () => () => {}, getGitBranch: () => null }); }, setWidget: (k, f) => { if (k === "phi-status") widget = f; }, setStatus() {}, setWorkingMessage() {}, onTerminalInput: () => () => {} } };
	await handlers.get("pi:session_start")?.({}, ctx);
	const row = widget({ requestRender() {} }, { fg: (_c, t) => t });
	await handlers.get("pi:agent_start")?.({}, ctx);
	for (const s of [statuses, new Map()]) { statuses.clear(); for (const [k, v] of s) statuses.set(k, v); assert.deepEqual(row.render(80), [], "no blank-only rows while working"); }
	await handlers.get("pi:agent_end")?.({}, ctx);
	statuses.clear();
	assert.deepEqual(row.render(80), [], "idle with nothing to say: 0 lines, not a blank row");
	statuses.set("phi-background", "1 job running"); statuses.set("phi-check-time", "check 18:00");
	assert.match(row.render(80).join(""), /check 18:00/, "idle shows the job's check");
	row.dispose?.();
});
