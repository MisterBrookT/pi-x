// @area health @speed commit
import "./phi-host.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { classify, fromMessage, read, record } from "../../plugins/account/usage.ts";

test("classify tags each coordination trigger and keeps unknown unknown", () => {
	assert.equal(classify({ messageType: "user", prompt: "fix it", source: "interactive" }), "user");
	assert.equal(classify({ messageType: "user", prompt: "[4u: hourly review, 2026-11-05 10:00]" }), "hourly-review");
	assert.equal(classify({ messageType: "user", prompt: "[4u: new messages, x]" }), "filter-batch");
	assert.equal(classify({ messageType: "user", prompt: "hello", source: "extension" }), "unknown");
	assert.equal(classify({ messageType: "custom", customType: "phi-chat-check" }), "wait-check");
	assert.equal(classify({ messageType: "custom", customType: "phi-chat" }), "chat-note");
	assert.equal(classify({ messageType: "custom", customType: "phi-watchdog" }), "watchdog");
	assert.equal(classify({ messageType: "custom", customType: "phi-resume" }), "reload-resume");
	assert.equal(classify({ messageType: "custom", customType: "other" }), "custom:other");
});

test("missing token counts stay absent and are not zero", () => {
	const r = fromMessage({ provider: "p", model: "m", stopReason: "error", errorMessage: "429 rate limit" }, { session: "s", trigger: "watchdog", turn: 0 });
	assert.equal(r.total, undefined); assert.equal(r.limited, true);
});

test("records round-trip; a corrupt line is skipped", () => {
	const path = join(mkdtempSync(join(tmpdir(), "usagekit-")), "u.jsonl");
	const msg = t => ({ provider: "phi-anthropic", model: "opus", stopReason: "stop", usage: { input: t, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: t + 1, cost: { total: 0 } } });
	record(fromMessage(msg(9), { session: "a", trigger: "wait-check", turn: 0 }), path);
	record(fromMessage(msg(99), { session: "b", trigger: "hourly-review", turn: 0, account: "x" }), path);
	writeFileSync(path, require_append(path), { flag: "a" });
	const rs = read(path);
	assert.equal(rs.length, 2, "corrupt lines are skipped");
	assert.deepEqual(rs.map(r => [r.session, r.trigger, r.total, r.account]), [["a", "wait-check", 10, undefined], ["b", "hourly-review", 100, "x"]]);
});
const require_append = () => "not json\n";

test("a response is a hop when it only coordinates, work when it calls any real tool", async () => {
	const { partOf } = await import("../../plugins/account/usage.ts");
	assert.equal(partOf({ content: [{ type: "text", text: "ok" }] }), "hop");
	assert.equal(partOf({ content: [{ type: "toolCall", name: "chat" }, { type: "toolCall", name: "todo" }] }), "hop");
	assert.equal(partOf({ content: [{ type: "toolCall", name: "chat" }, { type: "toolCall", name: "bash" }] }), "work");
});
