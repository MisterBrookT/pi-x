// @area background/subagents @speed commit
import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";
// brook 2026-11-22 (/strip): these rules describe the full strip; lean (the default) folds it to one line each.
{ const { createJiti: cj } = await import("jiti"); (await cj(import.meta.url).import("../../plugins/shared/strip-registry.ts")).applyStripPreset("full", false); }
const jiti = createJiti(import.meta.url);
const { renderWidget } = await jiti.import("../../plugins/subagents/subagent-widget.ts");
const { SUBAGENT_SPINNER_FRAMES } = await jiti.import("../../plugins/shared/subagent-spinner.ts");

test("the helper line spins on its own, every 80 ms (brook 11-10: 'spinner not smooth')", () => {
	let factory, renders = 0, timers = [];
	const realSet = globalThis.setInterval, realNow = Date.now;
	let now = 1_000_000;
	globalThis.setInterval = (fn, ms) => { const t = { fn, ms, unref() {} }; timers.push(t); return t; };
	Date.now = () => now;
	try {
		renderWidget({ hasUI: true, mode: "tui", ui: { setWidget: (_k, v) => { factory = v; } } }, [{ id: "a", asyncId: "a", status: "running", startedAt: now - 5000, agents: ["worker"], steps: [{ agent: "worker", status: "running", label: "split remote" }] }]);
		const theme = { fg: (_c, s) => s, bold: s => s };
		const c = factory({ requestRender: () => renders++ }, theme);
		const a = c.render(80)[0];
		assert.ok(timers.some(t => t.ms === 80), "an 80 ms repaint timer runs");
		now += 80;
		const b = c.render(80)[0];
		const glyph = s => [...s].find(ch => SUBAGENT_SPINNER_FRAMES.includes(ch));
		assert.ok(glyph(a) && glyph(b) && glyph(a) !== glyph(b), `frame moves: ${glyph(a)} -> ${glyph(b)}`);
	} finally { globalThis.setInterval = realSet; Date.now = realNow; }
});
