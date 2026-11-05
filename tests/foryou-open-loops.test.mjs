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

test("order (brook 11-06): needs brook first, then the rest, each oldest first (not by wake time)", () => {
	const d = mkdtempSync(join(tmpdir(), "pix-open-"));
	const items = [
		loop("late-wake-old", { at: "2026-10-01T00:00:00Z", status: "later", wakeAt: "2099-06-01T00:00:00Z" }),
		loop("soon-wake-new", { at: "2026-10-20T00:00:00Z", status: "waiting", wakeAt: "2099-01-01T00:00:00Z" }),
		loop("onit-mid", { at: "2026-10-10T00:00:00Z", status: "onit" }),
		loop("you-new", { at: "2026-10-26T00:00:00Z" }), loop("you-old", { at: "2026-10-02T00:00:00Z" }),
	];
	writeFileSync(join(d, "inbox.jsonl"), items.map(i => JSON.stringify(i)).join("\n") + "\n");
	assert.deepEqual(openLoops(d, Date.parse("2026-10-28T00:00:00Z")).map(l => l.id), ["you-old", "you-new", "late-wake-old", "onit-mid", "soon-wake-new"]);
});
