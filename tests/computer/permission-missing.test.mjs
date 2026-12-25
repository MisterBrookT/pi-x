// @area tools @speed commit
// tools 2026-12-26: with a macOS permission missing, a computer call opened a dialog and hung until the script timed out.
// Rule: the call fails at once, names the switch and the app, and never asks; only the check action asks. Real bridge, fake helper.
import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";
import { createEventBus } from "@earendil-works/pi-coding-agent";
const jiti = createJiti(import.meta.url), load = f => jiti.import(`../../plugins/computer/${f}.ts`);
const { macosHelper } = await load("macos-helper"), { default: register } = await load("index"), bridge = await load("bridge");

const invariants = ["state-scoped-observations", "bounded-observation-history", "multi-root-forest", "progressive-disclosure", "atomic-physical-input", "concurrent-requests", "transactional-batching"];

/** `now`: what the running helper answers; `fresh`: what a restarted one answers. */
function start(now, fresh = now) {
	let answer = now, asked = 0, tool;
	const answers = p => ({ accessibility: p.ax, screenRecordingCapturable: p.screen, screenRecordingPreflight: p.screen });
	Object.assign(macosHelper, {
		ensureInstalled: async () => {}, ensureDaemon: async () => true,
		ensureProtocol: async () => ({ protocolVersion: 1, architectureVersion: 1, invariants, pid: 1 }),
		restart: async () => { answer = fresh; },
		command: async cmd => cmd === "checkPermissions" ? answers(answer) : {},
	});
	const events = createEventBus(), notices = [];
	register({ events, on() {}, registerTool: t => { tool = t; } }, { backend: bridge });
	const ui = { select: async () => { asked++; return "Cancel"; }, notify: (message, level) => notices.push({ message, level }) };
	const ctx = { mode: "tui", hasUI: true, ui };
	const query = { capabilityId: "computer", actions: [] };
	events.emit("phi:capability-actions:query", query);
	return { run: () => tool.execute("id", { script: "return 1;" }, undefined, undefined, ctx), check: () => query.actions.find(a => a.verb === "check").run(ctx), asked: () => asked, notices };
}

test("a call names each missing permission and the app, says not to retry, and never asks", async () => {
	for (const [now, names, not] of [
		[{ ax: false, screen: false }, /Accessibility and Screen Recording are off/, /^$/],
		[{ ax: true, screen: false }, /: Screen Recording is off/, /Accessibility/],
		[{ ax: false, screen: true }, /: Accessibility is off/, /Screen Recording/],
	]) {
		const s = start(now);
		await assert.rejects(s.run(), e => {
			assert.match(e.message, names); assert.doesNotMatch(e.message, not);
			assert.match(e.message, /pi-computer-use\.app/); assert.match(e.message, /Do not retry: use another way \(opencli/);
			return true;
		});
		assert.equal(s.asked(), 0);
	}
});

test("a switch turned on while the helper runs counts on the next call", async () => {
	const s = start({ ax: false, screen: false }, { ax: true, screen: true });
	assert.equal((await s.run()).isError, false);
	assert.equal(s.asked(), 0);
});

test("the check action asks the person", async () => {
	const s = start({ ax: false, screen: true });
	await s.check();
	assert.equal(s.asked(), 1);
	assert.equal(s.notices.at(-1).level, "warning");
});
