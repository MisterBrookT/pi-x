// @area ui-mac @speed commit
// @passes-on-base repo split 3b (2026-12-10): personal-plugin cases moved to phi-personal; the base cases are unchanged
// brook 11-02: one row, one spinner above the input. brook 11-09: "Waiting on X" stays here, where Thinking shows (not the footer). While working, Pi's Working row says what we wait on.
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
// One screen state, decision A (11-10): one wording everywhere from core/live-line.ts; the Mac Working row shows the same
// "Waiting on …" as the page, sidebar, hub and Otty, no longer "Working, waiting on …".
test("one wait format (brook 11-04): 'Waiting on a, b, next check HH:MM'", () => {
	const w = m({ "phi-chat-waits": "phi, phi-bell, news-infra, next check 14:30" });
	assert.equal(statusRowText(w), "Waiting on phi, phi-bell, news-infra, next check 14:30");
	assert.equal(statusRowText(m({ "phi-health": "evening: wrap up" })), undefined, "health is in the footer (brook 11-09)");
	assert.equal(placed(m({ "phi-health": "evening: wrap up" }), "footer"), "evening: wrap up");
	assert.equal(statusRowText(m({ "phi-chat-waits": "phi-ui", "phi-background": "1 job running, look 18:00" })), "Waiting on phi-ui, 1 background job running, next check 18:00");
	for (const t of [statusRowText(w)]) assert.doesNotMatch(t, /·|sessions|\(/, "no counts, no brackets, no '·'");
});

// brook 11-02: the phone's wait line blinked while Pi worked. The footer only paints when idle, so the status row it handed
// to the phone went stale. Since 11-10 (core step 4d) the store is written by a status listener; no query event.
test("the phone's status row is read live from the statuses, not from the last footer paint", async () => {
	const { default: footer } = await createJiti(import.meta.url).import("../../plugins/footer/index.ts");
	const { phoneFooter } = await createJiti(import.meta.url).import("../../plugins/core/screen-state.ts");
	const handlers = new Map(), statuses = new Map();
	const pi = { events: { on: (n, f) => handlers.set(n, f), emit: (n, d) => handlers.get(n)?.(d) }, on: (n, f) => handlers.set("pi:" + n, f), registerCommand() {}, registerShortcut() {}, registerTool() {}, registerFlag() {}, getFlag() {} };
	footer(pi);
	let footerFactory;
	const ctx = { hasUI: true, cwd: "/tmp", sessionManager: { getSessionId: () => "s", getSessionFile: () => undefined, getLeafId: () => null, getEntries: () => [] }, ui: { setFooter: f => { footerFactory = f; }, setWidget() {}, setStatus() {}, setWorkingMessage() {}, onTerminalInput: () => () => {} }, model: { id: "m" }, getContextUsage: () => undefined };
	await handlers.get("pi:session_start")?.({}, ctx);
	const f = footerFactory({ requestRender() {} }, { fg: (_c, t) => t }, { getExtensionStatuses: () => statuses, onBranchChange: () => () => {}, getGitBranch: () => null });
	const ask = () => phoneFooter().status;
	assert.equal(ask(), undefined);
	statuses.set("phi-chat-waits", "news-running: hold, check 21:09");  // set mid-turn; no footer paint follows
	assert.equal(ask(), "Waiting on news-running: hold, check 21:09");
	statuses.delete("phi-chat-waits");
	assert.equal(ask(), undefined);
	f.dispose();
});

// brook 11-03 (loud fan): an idle session with a wait or a background job repainted the whole TUI every 80 ms to spin the
// status row's glyph (12.5 frames/s, each re-rendering the footer over the whole branch, plus a terminal redraw).
// Idle, the row is static text; it repaints only when the statuses change. Pi's Working loader is the only animation, while working.
test("idle 'Waiting on <sessions>' row keeps its spinner (brook 10-31): it repaints on a timer and the frame turns", async () => {
	const { default: footer } = await createJiti(import.meta.url).import("../../plugins/footer/index.ts");
	const handlers = new Map(), statuses = new Map([["phi-chat-waits", "phi-ui: soak, check 21:09"]]);
	const pi = { events: { on: (n, f) => handlers.set(n, f), emit: (n, d) => handlers.get(n)?.(d) }, on: (n, f) => handlers.set("pi:" + n, f), registerCommand() {}, registerShortcut() {}, registerTool() {}, registerFlag() {}, getFlag() {}, appendEntry() {}, sendMessage() {} };
	footer(pi);
	let widget;
	const ctx = { hasUI: true, cwd: "/tmp", sessionManager: { getSessionId: () => "s", getSessionFile: () => undefined, getEntries: () => [], getLeafId: () => null }, ui: { setFooter: f => { f({ requestRender() {} }, { fg: (_c, t) => t }, { getExtensionStatuses: () => statuses, onBranchChange: () => () => {}, getGitBranch: () => null }); }, setWidget: (k, f) => { if (k === "phi-status") widget = f; }, setStatus() {}, setWorkingMessage() {}, theme: { fg: (_c, t) => t } }, getContextUsage: () => undefined, model: undefined };
	await handlers.get("pi:session_start")?.({}, ctx);
	let renders = 0;
	const row = widget({ requestRender: () => renders++ }, { fg: (_c, t) => t });
	const a = row.render(80).join("");
	assert.match(a, /waiting on phi-ui/);
	await new Promise(r => setTimeout(r, 400));
	assert.ok(renders >= 2, "the spinner repaints while waiting");
	assert.match(a, /^\S waiting on phi-ui/, "a spinner glyph leads the row");
	// 2026-12-02 (PR #74, hosted macOS): the frame is Date.now()-based; a slow runner can land on the same glyph after a
	// fixed 400 ms (the cycle wrapped). Wait for a different frame instead of sampling once.
	let b = row.render(80).join("");
	for (const t0 = Date.now(); b === a && Date.now() - t0 < 3000; b = row.render(80).join("")) await new Promise(r => setTimeout(r, 20));
	assert.notEqual(b, a, "the frame turns");
	row.dispose?.();
});

// brook 11-03: the footer summed usage over the whole session on every paint. It now adds only new entries; totals stay exact.
test("footer usage totals stay exact as entries are added, and reset when the branch is replaced", async () => {
	const { default: footer } = await createJiti(import.meta.url).import("../../plugins/footer/index.ts");
	const handlers = new Map();
	const pi = { events: { on: (n, f) => handlers.set(n, f), emit: (n, d) => handlers.get(n)?.(d) }, on: (n, f) => handlers.set("pi:" + n, f), registerCommand() {}, registerShortcut() {}, registerTool() {}, registerFlag() {}, getFlag() {}, appendEntry() {}, sendMessage() {} };
	footer(pi);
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
	const handlers = new Map(), statuses = new Map([["phi-chat-waits", "phi-ui"]]);
	const pi = { events: { on: (n, f) => handlers.set(n, f), emit: (n, d) => handlers.get(n)?.(d) }, on: (n, f) => handlers.set("pi:" + n, f), registerCommand() {}, registerShortcut() {}, registerTool() {}, registerFlag() {}, getFlag() {}, getThinkingLevel: () => "low" };
	footer(pi);
	let widget;
	const ctx = { hasUI: true, cwd: "/tmp", sessionManager: { getSessionId: () => "s", getSessionFile: () => undefined, getEntries: () => [], getLeafId: () => null }, ui: { setFooter: f => { f({ requestRender() {} }, { fg: (_c, t) => t }, { getExtensionStatuses: () => statuses, onBranchChange: () => () => {}, getGitBranch: () => null }); }, setWidget: (k, f) => { if (k === "phi-status") widget = f; }, setStatus() {}, setWorkingMessage() {}, onTerminalInput: () => () => {} } };
	await handlers.get("pi:session_start")?.({}, ctx);
	const row = widget({ requestRender() {} }, { fg: (_c, t) => t });
	await handlers.get("pi:agent_start")?.({}, ctx);
	for (const s of [statuses, new Map()]) { statuses.clear(); for (const [k, v] of s) statuses.set(k, v); assert.deepEqual(row.render(80), [], "no blank-only rows while working"); }
	await handlers.get("pi:agent_end")?.({}, ctx);
	statuses.clear();
	assert.deepEqual(row.render(80), [], "idle with nothing to say: 0 lines, not a blank row");
	statuses.set("phi-chat-waits", "phi-ui");
	assert.match(row.render(80).join(""), /waiting on phi-ui/, "idle still shows the wait");
	row.dispose?.();
});

// brook 11-09 (4u 4350bb68, third ask): "sometimes it is 'thinking..', if it has waiting, then 'working, waiting for ...'".
// Mac TUI: one spinner row. Working: Pi's Working row carries the wait and our row is 0 lines. Idle: our row alone spins with it.
// The footer never holds the wait.
test("Mac: one spinner row holds the wait, busy or idle; never in the footer", async () => {
	const { default: footer } = await createJiti(import.meta.url).import("../../plugins/footer/index.ts");
	const handlers = new Map(), statuses = new Map([["phi-chat-waits", "phi (one screen model)"]]);
	const pi = { events: { on: (n, f) => handlers.set(n, f), emit: (n, d) => handlers.get(n)?.(d) }, on: (n, f) => handlers.set("pi:" + n, f), registerCommand() {}, registerShortcut() {}, registerTool() {}, registerFlag() {}, getFlag() {}, getThinkingLevel: () => "low" };
	footer(pi);
	let widget, foot, working;
	const ctx = { hasUI: true, cwd: "/tmp", sessionManager: { getSessionId: () => "s", getSessionFile: () => undefined, getEntries: () => [], getLeafId: () => null }, ui: { setFooter: f => { foot = f({ requestRender() {} }, { fg: (_c, t) => t }, { getExtensionStatuses: () => statuses, onBranchChange: () => () => {}, getGitBranch: () => null, getAvailableProviderCount: () => 1 }); }, setWidget: (k, f) => { if (k === "phi-status") widget = f; }, setStatus() {}, setWorkingMessage: m => { working = m; }, onTerminalInput: () => () => {} }, getContextUsage: () => undefined };
	await handlers.get("pi:session_start")?.({}, ctx);
	const row = widget({ requestRender() {} }, { fg: (_c, t) => t });
	assert.match(row.render(120).join(""), /^\S waiting on phi$/, "idle: one spinning row");
	await handlers.get("pi:agent_start")?.({}, ctx);
	// brook 12-03: Pi's Working row keeps its own text; the wait stays on our row, without a second spinner.
	assert.deepEqual(row.render(120), ["waiting on phi"], "working: the wait stays on the strip row, not spinning");
	assert.equal(working, undefined, "Pi's Working row is never given the wait");
	assert.doesNotMatch((foot?.render(160) ?? []).join("\n"), /Waiting|waiting/, "never in the footer");
	row.dispose?.(); foot?.dispose?.();
});
