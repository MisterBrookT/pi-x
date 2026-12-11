// @area ui-mac @speed pr
// brook 2026-11-20: "on the screen there should always be one spinner; every code change moves it back."
// Rule: at any moment at most ONE timer animates the Mac screen. While Pi's working loader runs (its own 80 ms interval),
// Phi starts no repaint interval and rides it; idle with running subagents, one shared 80 ms tick (shared/screen-tick.ts)
// drives the subagent line, the footer wait row, the 1 s subagent data tick, /btw and the Otty report. This test loads the
// real plugins (footer, subagents, terminal-support, subagent widget), counts live setIntervals, and fails above one.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";
import { createEventBus } from "@earendil-works/pi-coding-agent";

const live = new Map();
const realSet = globalThis.setInterval, realClear = globalThis.clearInterval;
globalThis.setInterval = (f, ms, ...a) => { const h = realSet(f, ms, ...a); live.set(h, { ms, stack: new Error().stack.split("\n").slice(2, 5).join(" | ") }); return h; };
globalThis.clearInterval = h => { live.delete(h); return realClear(h); };
const dir = mkdtempSync(join(tmpdir(), "phi-one-spinner-"));
Object.assign(process.env, { PI_CODING_AGENT_DIR: dir, PHI_HOME: dir });
const jiti = createJiti(import.meta.url);
const tick = await jiti.import("../../plugins/shared/screen-tick.ts");
const { animateSubagentWidget } = await jiti.import("../../plugins/shared/subagent-spinner.ts");
const { registerSubagentLines } = await jiti.import("../../plugins/subagents/index.ts");
const footer = await jiti.import("../../plugins/footer/index.ts", { default: true });

const screenTimers = () => [...live.values()].filter(t => t.ms <= 1000);
const handlers = new Map();
const pi = new Proxy({ events: createEventBus(), on: (e, h) => handlers.set(e, [...(handlers.get(e) ?? []), h]), getActiveTools: () => [], getAllTools: () => [], getThinkingLevel: () => "off" }, { get: (t, k) => k in t ? t[k] : () => {} });
const fake = { requestRender() {}, terminal: { write() {}, columns: 80, rows: 24 } };
const theme = { fg: (_c, s) => s, bg: (_c, s) => s, bold: s => s };
const ctx = { cwd: "/tmp", mode: "tui", hasUI: true, isIdle: () => true, modelRegistry: { find() {}, getAvailable: () => [], getAll: () => [] },
	sessionManager: { getEntries: () => [], getBranch: () => [], getSessionId: () => "t", getSessionFile: () => undefined, getLeafId: () => "l", getCwd: () => "/tmp", getSessionName: () => undefined },
	getContextUsage: () => undefined, ui: new Proxy({ setWidget: (_k, f) => { if (typeof f === "function") try { f(fake, theme)?.render?.(80); } catch {} }, setFooter: () => {} }, { get: (t, k) => k in t ? t[k] : () => {} }) };
const emit = async (e, ev = {}) => { for (const h of handlers.get(e) ?? []) try { await h(ev, ctx); } catch {} };

test("one screen timer: busy + subagents rides Pi's loader, idle + subagents shares one 80 ms tick", async () => {
	footer(pi); registerSubagentLines(pi);
	await emit("session_start", { reason: "startup" });
	// A running subagent line (spinner frame) and the subagent 1 s data tick, like a live run.
	const line = animateSubagentWidget(() => ({ render: () => ["⠋ worker  doing  3s"], invalidate() {} }))(fake, theme);
	line.render(80);
	tick.tickSubscribe("subagent-lines", { ms: 1000, fn: () => {} });
	tick.tickSubscribe("otty-report", { ms: 1000, fn: () => {} });
	tick.tickSubscribe("btw", { ms: 1000, tui: fake });

	await emit("agent_start");
	const busy = screenTimers();
	// Pi's loader is the one spinner; Phi may keep one data tick (1 s), never an 80 ms repaint of its own.
	assert.ok(busy.length <= 1, `busy: ${busy.length} screen timers\n${busy.map(t => `${t.ms} ms ${t.stack}`).join("\n")}`);
	assert.ok(busy.every(t => t.ms >= 1000), "busy: no Phi repaint beside Pi's loader");

	await emit("agent_end");
	const idle = screenTimers();
	assert.equal(idle.length, 1, `idle: ${idle.length} screen timers\n${idle.map(t => `${t.ms} ms ${t.stack}`).join("\n")}`);
	assert.equal(idle[0].ms, 80, "idle: the one tick runs at the spinner cadence");

	line.dispose(); for (const k of tick.tickKeys()) tick.tickUnsubscribe(k);
	await emit("session_shutdown", { reason: "quit" });
	assert.equal(screenTimers().length, 0, "nothing left");
});
