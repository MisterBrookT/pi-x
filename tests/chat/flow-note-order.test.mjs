// @area chat @group commit
// Notes between sessions keep the order they were sent in, also within one millisecond.
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const C = await import("../../plugins/chat/chat.ts");

test("two notes sent in the same millisecond arrive in the order sent", () => {
	const root = mkdtempSync(join(tmpdir(), "chat-order-")), real = Date.now;
	Date.now = () => 1794560000000;
	try { for (let i = 0; i < 40; i++) C.send("a", "b", `n${i}`, root); } finally { Date.now = real; }
	const dir = join(root, "b", "inbox");
	assert.deepEqual(readdirSync(dir).filter(f => f.endsWith(".json")).sort().map(f => JSON.parse(readFileSync(join(dir, f), "utf8")).text), Array.from({ length: 40 }, (_, i) => `n${i}`));
});
