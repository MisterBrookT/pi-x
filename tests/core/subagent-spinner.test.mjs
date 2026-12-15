// @area background/subagents @speed commit
// brook 2026-12-11: "every extra extension like subagents should move to phi-brook": these cases moved from phi's tests/core/subagent-spinner.test.mjs with the plugins they test.
// @passes-on-base the collapsed-summary test was removed with the line it covered (brook 12-02)
import assert from "node:assert/strict";
import test from "node:test";
import {
	advanceSpinnerFrames,
	animateSubagentWidget,
	hasSpinnerFrame,
	SUBAGENT_SPINNER_FRAMES,
	SUBAGENT_SPINNER_INTERVAL_MS,
	spinnerFrameStep,
	withAnimatedSubagentWidgets,
} from "../../plugins/shared/subagent-spinner.ts";

const fakeTimers = () => {
	const state = { now: 0, callbacks: new Map(), nextId: 1, cleared: [] };
	return {
		state,
		timers: {
			setInterval: (fn, ms) => {
				const id = { id: state.nextId++, ms, unref: () => {} };
				state.callbacks.set(id, fn);
				return id;
			},
			clearInterval: (id) => {
				state.callbacks.delete(id);
				state.cleared.push(id);
			},
			now: () => state.now,
		},
	};
};









test("the real upstream async widget animates at deterministic 80ms ticks", async () => {
	const { createJiti } = await import("jiti");
	const { renderWidget } = await createJiti(import.meta.url).import("../../node_modules/pi-subagents/src/tui/render.js");
	const widgets = new Map();
	const theme = { fg: (_color, text) => text, bold: (text) => text };
	const ui = { theme, setWidget: (key, content) => widgets.set(key, content), getToolsExpanded: () => false };
	const ctx = { hasUI: true, mode: "tui", ui };

	renderWidget(ctx, [{
		asyncId: "a1",
		status: "running",
		startedAt: Date.now() - 3000,
		updatedAt: Date.now(),
		description: "demo",
		agents: ["worker"],
		totalTokens: { total: 100 },
	}]);

	const factory = widgets.get("subagent-async");
	assert.equal(typeof factory, "function");
	let repaints = 0;
	const { state, timers } = fakeTimers();
	const component = animateSubagentWidget(factory, { timers })({ requestRender: () => repaints++ }, theme);
	const frames = new Set();
	for (let step = 0; step < 3; step++) {
		const lines = component.render(80);
		assert.ok(hasSpinnerFrame(lines), "upstream renders a spinner glyph while running");
		for (const line of lines) for (const character of line) if (SUBAGENT_SPINNER_FRAMES.includes(character)) frames.add(character);
		state.now += SUBAGENT_SPINNER_INTERVAL_MS;
		for (const callback of state.callbacks.values()) callback();
	}
	assert.ok(frames.size > 1, `spinner frame must change over time, saw ${[...frames].join("")}`);
	assert.ok(repaints > 0, "wrapper requests repaints at the spinner cadence");
	component.dispose();
});

