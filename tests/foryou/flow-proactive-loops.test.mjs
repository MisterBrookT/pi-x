// @area 4u @speed commit
// @passes-on-base 12-05 B v2: only the note-thread test was deleted (items have no notes any more)
// Open loops: a reply moves a loop instead of leaving it stale; ✕ / done / "on it" from every view.
// brook 11-09: no later/waiting state; old ones read as pending.
import { fyClose, fySeed } from "../helpers/fy-db.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import * as __m11 from "../../plugins/foryou/hub.ts";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as __m12 from "../../plugins/foryou/proactive-store.ts";
const { forYouView, readOpen, takeItem } = __m12;

const DAY = 86_400_000;
const now = Date.parse("2026-10-09T10:00:00Z");
const loop = (id, extra = {}) => ({ id, at: "2026-10-09T08:34:00Z", title: `Loop ${id}`, why: "W", action: "A", refs: [], source: "王梓萱", sourceKey: "feishu:a", howToRead: "", status: "pending", ...extra });
const inbox = (...items) => { const d = mkdtempSync(join(tmpdir(), "phi-loops-")); fySeed(d, items.map(i => JSON.stringify(i)).join("\n") + "\n"); return d; };

test("store: a closed loop is handled, @ takes it 'on it'; the view splits needs-you / on it / handled", () => {
	const dir = inbox(loop("a"), loop("b"), loop("c"), loop("d", { due: "2026-10-16" }));
	fyClose(dir, "b", "dismissed");
	assert.ok(takeItem("c", "sess-9", dir));
	const v = forYouView(dir, now);
	assert.deepEqual(v.pending.map(i => i.id).sort(), ["a", "d"]);
	assert.deepEqual(v.onit.map(i => [i.id, i.session]), [["c", "sess-9"]]);
	assert.equal("later" in v, false, "no later group");
	assert.deepEqual(v.handled.map(i => i.id), ["b"]);
	assert.deepEqual(readOpen(dir, now).map(i => i.id).sort(), ["a", "c", "d"], "@ offers every open loop");
	fyClose(dir, "c");
	assert.equal(takeItem("c", "s", dir), undefined);
});

test("work sessions are told how to move a loop on (next) or leave a note", async () => {
	const { actPrompt } = await import("../../plugins/foryou/proactive.ts");
	const p = actPrompt(loop("z"), "/tmp/x");
	assert.match(p, /PHI_PROACTIVE_DIR=\/tmp\/x node .*foryou\/daemon\.ts note z "/);
	assert.match(p, /foryou\/daemon\.ts next z "<1-3 word outcome button/);
});

