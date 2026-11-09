// @area 4u @speed fast
// brook 11-09: "this part, you cut by yourself": the 4u prompt carries only the latest note per loop.
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loopsList } from "../plugins/foryou/proactive-store.ts";
test("4u loops list (was the prompt): only the latest note of each loop", () => {
	const dir = mkdtempSync(join(tmpdir(), "fy-")); process.env.PIX_HOME = dir;
	const item = { id: "aaaa1111", at: new Date().toISOString(), title: "Loop T", source: "x", status: "pending", note: "- 2026-11-01: OLD ONE\n- 2026-11-02: OLD TWO\n- 2026-11-09: NEWEST" };
	writeFileSync(join(dir, "inbox.jsonl"), JSON.stringify(item) + "\n");
	const p = loopsList(dir, [], Date.now());
	assert.match(p, /latest: 2026-11-09: NEWEST/);
	assert.doesNotMatch(p, /OLD ONE|OLD TWO/);
});
