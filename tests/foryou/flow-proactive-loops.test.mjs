// @area 4u @speed commit
// @passes-on-base 2026-12-26: only drops the use of removed mention code; what it checks is unchanged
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
import { allItems, db } from "../../plugins/foryou/db.ts";
const { forYouView, readOpen } = __m12;

const DAY = 86_400_000;
const now = Date.parse("2026-10-09T10:00:00Z");
const loop = (id, extra = {}) => ({ id, at: "2026-10-09T08:34:00Z", title: `Loop ${id}`, why: "W", action: "A", refs: [], source: "王梓萱", sourceKey: "feishu:a", howToRead: "", status: "pending", ...extra });
const inbox = (...items) => { const d = mkdtempSync(join(tmpdir(), "phi-loops-")); fySeed(d, items.map(i => JSON.stringify(i)).join("\n") + "\n"); return d; };

test("store: a closed loop is handled, one a session took is on it; the view splits needs-you / on it / handled", () => {
	const dir = inbox(loop("a"), loop("b"), loop("c", { status: "onit", session: "sess-9" }), loop("d", { due: "2026-10-16" }));
	fyClose(dir, "b", "dismissed");
	const v = forYouView(dir, now);
	assert.deepEqual(v.pending.map(i => i.id).sort(), ["a", "d"]);
	assert.deepEqual(v.onit.map(i => [i.id, i.session]), [["c", "sess-9"]]);
	assert.equal("later" in v, false, "no later group");
	assert.deepEqual(v.handled.map(i => i.id), ["b"]);
	assert.deepEqual(readOpen(dir, now).map(i => i.id).sort(), ["a", "c", "d"]);
});

test("store: the open list keeps its order and never reads a closed item", () => {
	const at = h => `2026-10-09T0${h}:00:00Z`;
	const dir = inbox(loop("a", { at: at(3) }), loop("tie1", { at: at(5) }), loop("tie2", { at: at(5) }), loop("on", { at: at(8), status: "onit", session: "s" }), loop("z", { at: at(1) }), loop("shut", { at: at(6) }));
	fyClose(dir, "shut");
	assert.deepEqual(readOpen(dir, now).map(i => i.id), ["tie2", "tie1", "a", "z", "on"]);
	db(dir).prepare("UPDATE items SET extra='not json' WHERE id='shut'").run(); // reading it throws
	assert.throws(() => allItems(dir));
	assert.equal(readOpen(dir, now).length, 5);
});
