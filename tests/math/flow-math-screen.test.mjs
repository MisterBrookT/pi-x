// @area ui-mac @speed pr
// brook 2026-11-23: "math doesn't render in the phi TUI ... $$\$1 \;\rightarrow\; 1\ \text{YES} + 1\ \text{NO}$$ showed raw."
// A real Pi TUI with every phi plugin: the faux model's math reply shows as Unicode; the saved text is unchanged.
// Since pi 1.9.1 Pi's own Markdown renders LaTeX (pi-tui latex.js), so the math plugin is gone; this guards that native rendering holds.
import test from "node:test";
import assert from "node:assert/strict";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import { startRecordedPi, until } from "../helpers/tui-recorder.mjs";

const TEX = "Each pair: $$\\$1 \\;\\rightarrow\\; 1\\ \\text{YES} + 1\\ \\text{NO}$$ and $x^2$, costs $0.30 and $0.70.";

test("Mac TUI shows '$1 → 1 YES + 1 NO'; the session keeps the raw LaTeX", { timeout: 60_000 }, async t => {
	const r = await startRecordedPi();
	t.after(() => r.stop());
	await until(() => r.probe.ctx && r.writes.length > 0, 10_000, "first paint");
	const session = r.runtime.session;
	session.agent.state.model = r.faux.getModel();
	r.faux.setResponses([fauxAssistantMessage(TEX)]);
	await session.prompt("odds?");
	const has = s => r.screen.screen().some(l => l.includes(s));
	await until(() => has("$1 → 1 YES + 1 NO"), 10_000, "rendered math");
	assert.ok(has("x²"), r.screen.screen().join("\n"));
	assert.ok(has("costs $0.30 and $0.70."), "currency untouched");
	const last = session.messages.at(-1);
	assert.equal(last.content[0].text, TEX, "saved text unchanged");
});
