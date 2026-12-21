// @area health @speed commit
import "./phi-host.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { classify, fromMessage, quotas, read, record, summarize } from "../../plugins/account/usage.ts";
import { seed } from "../helpers/phi-state.mjs";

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

test("missing token counts stay absent and are reported as unknown turns, not zero", () => {
	const r = fromMessage({ provider: "p", model: "m", stopReason: "error", errorMessage: "429 rate limit" }, { session: "s", trigger: "watchdog", turn: 0 });
	assert.equal(r.total, undefined); assert.equal(r.limited, true);
	const [row] = summarize([r]);
	assert.equal(row.unknownTurns, 1); assert.equal(row.total, 0); assert.equal(row.limited, 1);
});

test("records round-trip and the heaviest trigger comes first with its share", () => {
	const path = join(mkdtempSync(join(tmpdir(), "usagekit-")), "u.jsonl");
	const msg = t => ({ provider: "phi-anthropic", model: "opus", stopReason: "stop", usage: { input: t, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: t + 1, cost: { total: 0 } } });
	record(fromMessage(msg(9), { session: "a", trigger: "wait-check", turn: 0 }), path);
	record(fromMessage(msg(99), { session: "b", trigger: "hourly-review", turn: 0, account: "x" }), path);
	writeFileSync(path, require_append(path), { flag: "a" });
	const rs = read(path);
	assert.equal(rs.length, 2, "corrupt lines are skipped");
	const rows = summarize(rs);
	assert.deepEqual(rows.map(r => r.key), ["hourly-review", "wait-check"]);
	assert.equal(rows[0].total, 100); assert.ok(Math.abs(rows[0].share - 100 / 110) < 1e-9);
	assert.equal(summarize(rs, r => r.account ?? "unknown")[0].key, "x");
});
const require_append = () => "not json\n";

test("quotas reads account windows read-only and leaves unknowns out", () => {
	const d = mkdtempSync(join(tmpdir(), "usagekit-q-"));
	seed(d, "accounts-usage.json", { a: { left: 34, fiveHourResetsAt: "2026-11-05T10:00:00Z", coolUntil: 1 }, b: {}, _active: { id: "a" } });
	const q = quotas(d);
	assert.deepEqual(q.map(x => x.id), ["a", "b"]);
	assert.equal(q[0].left, 34); assert.equal(q[1].left, undefined);
});

test("backfill charges each assistant message to the last wake, plain user text stays ambiguous", async () => {
	const { fromSessionLog } = await import("../../plugins/account/usage.ts");
	const a = n => JSON.stringify({ type: "message", timestamp: "2026-11-05T10:00:00Z", message: { role: "assistant", provider: "p", model: "m", usage: { input: n, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: n } } });
	const rs = fromSessionLog([
		JSON.stringify({ type: "custom_message", customType: "phi-chat-check" }), a(5), a(6),
		JSON.stringify({ type: "message", message: { role: "user", content: [{ type: "text", text: "[4u: hourly review, x]" }] } }), a(7),
		JSON.stringify({ type: "message", message: { role: "user", content: "hi" } }), a(8), "garbage",
	], "s");
	assert.deepEqual(rs.map(r => [r.trigger, r.turn, r.total]), [["wait-check", 0, 5], ["wait-check", 1, 6], ["hourly-review", 0, 7], ["user-or-extension", 0, 8]]);
});

test("a response is a hop when it only coordinates, work when it calls any real tool", async () => {
	const { partOf } = await import("../../plugins/account/usage.ts");
	assert.equal(partOf({ content: [{ type: "text", text: "ok" }] }), "hop");
	assert.equal(partOf({ content: [{ type: "toolCall", name: "chat" }, { type: "toolCall", name: "todo" }] }), "hop");
	assert.equal(partOf({ content: [{ type: "toolCall", name: "chat" }, { type: "toolCall", name: "bash" }] }), "work");
	const rows = summarize([
		fromMessage({ content: [{ type: "toolCall", name: "chat" }], usage: { totalTokens: 10 } }, { session: "s", trigger: "chat-note", turn: 0 }),
		fromMessage({ content: [{ type: "toolCall", name: "edit" }], usage: { totalTokens: 90 } }, { session: "s", trigger: "chat-note", turn: 1 }),
	], r => `${r.trigger} ${r.part}`);
	assert.deepEqual(rows.map(r => [r.key, r.total]), [["chat-note work", 90], ["chat-note hop", 10]]);
});
