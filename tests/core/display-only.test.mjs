// @area health @speed commit
// brook 11-10 00:1x: "messages only brook sees (rest guard, health, plugin notices; never in any agent's context)
// need their own clear style on Mac, iPad and iPhone: e.g. a small 'only you' tag plus a distinct muted color".
import test from "node:test";
import assert from "node:assert/strict";
import { createJiti } from "jiti";
import { mkdtempSync } from "node:fs";
delete process.env.PI_SUBAGENT_CHILD;
process.env.PHI_HOME = mkdtempSync("/tmp/onlyyou-home-");
const jiti = createJiti(import.meta.url);
const { DISPLAY_ONLY, displayOnly } = await jiti.import("../../plugins/core/display-only.ts");
const { hostEvents } = await import("../helpers/host-events.mjs");
const { default: health } = await jiti.import("../../plugins/health/index.ts");
const { remoteMessages } = await jiti.import("../../plugins/remote/session/remote-state.ts");

const boot = () => {
	const h = {}, renderers = {};
	const pi = { events: hostEvents(), on: (e, f) => (h[e] = f), sendMessage() {}, getSessionName: () => "s", registerMessageRenderer: (t, r) => (renderers[t] = r) };
	health(pi, { now: () => new Date(2026, 10, 9, 12), config: () => ({ evening: ["18:00", "07:00"] }), log() {} });
	return { h, renderers };
};

test("one list defines display-only types, phi-health first; every listed type is dropped from the model request", () => {
	assert.equal(DISPLAY_ONLY[0], "phi-health");
	assert.equal(displayOnly("phi-health"), true);
	assert.equal(displayOnly("phi-chat"), false);
	const { h } = boot();
	const messages = [{ role: "user", content: "hi" }, ...DISPLAY_ONLY.map(t => ({ role: "custom", customType: t, content: "secret", display: true })), { role: "custom", customType: "phi-chat", content: "agent sees" }];
	const out = h.context({ messages }).messages;
	assert.deepEqual(out.map(m => m.customType ?? m.role), ["user", "phi-chat"]);
});

test("remote-state marks a display-only message onlyYou and leaves agent messages unmarked", () => {
	const out = remoteMessages([
		{ role: "custom", customType: "phi-health", content: "evening: wrap up", display: true, timestamp: 1 },
		{ role: "custom", customType: "phi-watchdog", content: "stuck tool", display: true, timestamp: 2 },
	]);
	assert.equal(out[0].onlyYou, true);
	assert.match(out[0].html, /only you/);
	assert.ok(!out[1].onlyYou);
});

test("Mac TUI render of a phi-health message carries the 'only you' tag", () => {
	const { renderers } = boot();
	assert.equal(typeof renderers["phi-health"], "function");
	const theme = { fg: (_c, s) => s, bg: (_c, s) => s, italic: s => s, bold: s => s };
	const lines = renderers["phi-health"]({ customType: "phi-health", content: "evening: wrap up", display: true }, { expanded: false }, theme).render(80).join("\n");
	assert.match(lines, /only you/);
	assert.match(lines, /evening: wrap up/);
});
