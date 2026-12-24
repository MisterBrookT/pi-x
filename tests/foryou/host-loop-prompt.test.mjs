// @area 4u @speed commit
// @passes-on-base moved from standalone.test.mjs, which now runs without the Phi app
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createEventBus } from "@earendil-works/pi-coding-agent";
import register from "../../plugins/foryou/index.ts";
import { host } from "../../plugins/foryou/host.ts";

test("with the host: a Phi loop prompt folds into one phi-loop message", async t => {
	const dir = await mkdtemp(join(tmpdir(), "4u-host-"));
	t.after(() => rm(dir, { recursive: true, force: true }));
	const events = createEventBus(), inputs = [], sent = [];
	events.on("phi:host:foryou", part => Object.assign(part, host({ events })));
	register({ events, on: (n, f) => { if (n === "input") inputs.push(f); }, registerTool() {}, registerShortcut() {}, registerCommand() {}, registerMessageRenderer() {},
		getActiveTools: () => [], setActiveTools() {}, getSessionName: () => "learn", sendMessage: (m, o) => sent.push([m, o]) }, { dir, cardPollMs: 60_000 });
	const text = "A proactive loop from x:\n\n**Pick the venue**\nWhy: y\n\nWhen you stop, record where the loop stands";
	let r;
	for (const f of inputs) { r = await f({ source: "extension", text }, { isIdle: () => true }) ?? r; if (r?.action === "handled") break; }
	assert.equal(r.action, "handled");
	assert.equal(sent[0][0].customType, "phi-loop");
	assert.equal(sent[0][0].details.title, "Pick the venue");
});
