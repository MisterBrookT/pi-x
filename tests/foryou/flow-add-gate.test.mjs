// @area 4u @speed commit
// 2026-12-16: "only brook puts items on his 4u list"; intake may still surface a person's ask.
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import register from "../../plugins/foryou/index.ts";
import { insertItem, openItems } from "../../plugins/foryou/db.ts";
import { applyRound } from "../../plugins/foryou/round.ts";

const scratch = () => mkdtempSync(join(tmpdir(), "4u-gate-"));
const text = "Add a reminder for Friday";

test("a source label alone cannot authorize a write", () => {
	const dir = scratch();
	assert.throws(() => insertItem({ title: text, source: "Feishu", sourceKey: "feishu:chat" }, dir), /4u add refused/);
	assert.deepEqual(openItems(dir), []);
});

test("the add tool accepts direct input only for the run that starts with it", async t => {
	const dir = scratch(), handlers = new Map(), events = new Map();
	let tool;
	const pi = { events: { on: (name, fn) => events.set(name, fn) }, on: (event, fn) => handlers.set(event, [...(handlers.get(event) ?? []), fn]), registerTool: t => { tool = t; }, registerShortcut() {}, registerCommand() {}, getActiveTools: () => [], setActiveTools() {}, registerMessageRenderer() {}, getSessionName: () => "learn" };
	register(pi, { dir });
	const ctx = { isIdle: () => true };
	const fire = async (event, e) => { for (const fn of handlers.get(event) ?? []) await fn(e, ctx); };
	const add = async () => (await tool.execute("id", { action: "add", text, source: "brook" }, undefined, undefined, ctx)).content[0].text;
	for (const source of [undefined, "extension", "chat", "background", "worker"]) {
		await fire("input", { source, text });
		await fire("before_agent_start", { messageType: "user", prompt: text });
		assert.match(await add(), /4u add refused/);
	}
	await fire("input", { source: "interactive", text });
	await fire("before_agent_start", { messageType: "custom", message: { customType: "phi-chat" } });
	assert.match(await add(), /4u add refused/);
	for (const customType of ["phi-chat", "phi-background-health", "phi-subagent"]) {
		await fire("before_agent_start", { messageType: "custom", message: { customType } });
		assert.match(await add(), /4u add refused/);
	}
	for (const source of ["interactive", "rpc"]) {
		await fire("input", { source, text });
		await fire("before_agent_start", { messageType: "user", prompt: text });
		assert.match(await add(), /Added/);
		await fire("agent_end", {});
		assert.match(await add(), /4u add refused/);
	}
	const phone = events.get("phi:brook-input");
	const runExtension = async () => {
		await fire("input", { source: "extension", text });
		await fire("before_agent_start", { messageType: "user", prompt: text });
		return add();
	};
	phone({ text: "A different prompt" });
	assert.match(await runExtension(), /4u add refused/);
	phone({ text });
	assert.match(await runExtension(), /Added/);
	await fire("agent_end", {});
	assert.match(await runExtension(), /4u add refused/, "the marker is consumed once");
	phone({ text });
	const clock = t.mock.method(Date, "now", () => Number.MAX_SAFE_INTEGER);
	assert.match(await runExtension(), /4u add refused/, "an expired marker is ignored");
	clock.mock.restore();

	const previous = process.env.PI_SUBAGENT_CHILD;
	try {
		process.env.PI_SUBAGENT_CHILD = "1";
		await fire("input", { source: "interactive", text });
		await fire("before_agent_start", { messageType: "user", prompt: text });
		assert.match(await add(), /4u add refused/);
	} finally {
		if (previous === undefined) delete process.env.PI_SUBAGENT_CHILD;
		else process.env.PI_SUBAGENT_CHILD = previous;
	}
});

test("intake adds an ask backed by a fresh message, not a note or a self message", () => {
	const dir = scratch(), key = "feishu:chat", id = "ask";
	const message = { id, sender: "Parker", text: "Brook, can you send the deck?", time: "2026-12-16T10:00:00Z" };
	const batch = { source: "Feishu: Parker", sourceKey: key, fresh: [message], context: [] };
	const verdict = refs => ({ add: [{ title: "Send the deck", source_key: key, msg_ids: refs }], close: [], merge: [], update: [], lines: [{ op: "create", name: "Work", memory: "" }] });
	assert.equal(applyRound(verdict([]), [batch], 1, dir, "Brook").added, 0);
	assert.equal(applyRound(verdict([id]), [{ ...batch, fresh: [{ ...message, sender: "Brook" }] }], 2, dir, "Brook").added, 0);
	assert.equal(applyRound(verdict([id]), [{ ...batch, fresh: [], context: [message] }], 3, dir, "Brook").added, 0);
	assert.deepEqual(openItems(dir), []);
	assert.equal(applyRound(verdict([id]), [batch], 4, dir, "Brook").added, 1);
	assert.deepEqual(openItems(dir).map(i => i.title), ["Send the deck"]);
});
