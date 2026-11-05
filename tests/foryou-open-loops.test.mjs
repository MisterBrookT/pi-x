// Strip and line cards must show the same loops (brook 11-05: strip showed 1 while 19 were open).
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { forYouView, openLoops } from "../plugins/foryou/proactive-store.ts";

const loop = (id, extra = {}) => ({ id, at: "2026-10-27T08:00:00Z", title: `Loop ${id}`, why: "W", action: "A", refs: [], source: "s", sourceKey: "x:" + id, howToRead: "", status: "pending", line: "kestrel", ...extra });

test("openLoops is every open loop ungrouped, needs-you first, and totals match the line cards", () => {
	const d = mkdtempSync(join(tmpdir(), "pix-open-"));
	const items = [loop("a"), loop("b", { at: "2026-10-27T07:00:00Z" }), loop("c", { status: "later", wakeAt: "2099-01-01T00:00:00Z" }), loop("d", { line: "phd", status: "later", wakeAt: "2099-01-01T00:00:00Z" }), loop("e", { status: "done" })];
	writeFileSync(join(d, "inbox.jsonl"), items.map(i => JSON.stringify(i)).join("\n") + "\n");
	writeFileSync(join(d, "lines.json"), JSON.stringify([{ id: "kestrel", name: "K", state: "", updated: "2026-10-27T08:00:00Z" }, { id: "phd", name: "P", state: "", updated: "2026-10-27T08:00:00Z" }]));
	const o = openLoops(d, Date.parse("2026-10-28T00:00:00Z"));
	assert.deepEqual(o.map(l => l.id), ["b", "a", "c", "d"], "two same-line needs-you loops stay separate rows");
	assert.deepEqual(o.map(l => l.you), [true, true, false, false]);
	const v = forYouView(d, Date.parse("2026-10-28T00:00:00Z"));
	assert.equal(v.openLoops.length, v.lines.reduce((n, l) => n + l.open, 0), "strip total == line-card total");
});
