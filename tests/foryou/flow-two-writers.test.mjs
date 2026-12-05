// @area 4u @speed commit
// brook 2026-12-05 (4u alerts B v2, approved): "Two writers only, enforced in code. Channels (Feishu, WeChat, DingTalk,
// Gmail, meetings, docs comments): the message model creates/closes these. round.ts rejects model create/close on
// source=health or session items, and those aren't in its closable list. Session notes (learn, 'later' reading lists):
// keep as items with source=session name; only brook closes them (not the model, not health)."
// Item model: "a 4u item = one row: id, text(title), source, source_key, refs, created, closed, closed_why, status, owner
// (+ extra JSON for count and last_seen). Drop the empty columns draft, why, action, how_to_read, note and prepared_at."
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const tmp = () => mkdtempSync(join(tmpdir(), "fy-writers-"));
const db = await import("../../plugins/foryou/db.ts");
const round = await import("../../plugins/foryou/round.ts");
const { addItem } = await import("../../plugins/foryou/items.ts");

test("the round model cannot close a health item or a session note; it closes channel items", () => {
	const dir = tmp();
	const h = db.insertItem({ title: "4u model step failed", source: "health", sourceKey: "health:4u-model" }, dir);
	const note = db.insertItem({ title: "Read later: TLA+", source: "learn" }, dir);
	const chat = db.insertItem({ title: "Noel asks for the CSV", source: "WeChat: Noel", sourceKey: "wechat:k" }, dir);
	const v = { add: [], merge: [{ item_id: note.id, msg_ids: ["m1"], title: "hijack" }], update: [{ item_id: h.id, title: "hijack" }], lines: [],
		close: [{ item_id: h.id, why: "x" }, { item_id: note.id, why: "x" }, { item_id: chat.id, why: "replied" }] };
	const r = round.applyRound(v, [{ source: "WeChat: Noel", sourceKey: "wechat:k", fresh: [{ id: "m1", time: "2026-12-05T10:00:00Z", sender: "K", text: "x" }], context: [] }], 1, dir);
	assert.equal(r.closed, 1);
	assert.deepEqual(db.openItems(dir).map(i => i.id).sort(), [h.id, note.id].sort());
	assert.equal(db.getItem(h.id, dir).title, "4u model step failed");
	assert.equal(db.getItem(note.id, dir).title, "Read later: TLA+");
	db.closeDb(dir);
});

test("only channel items are the model's (its open list); health and session items are not", () => {
	assert.equal(round.isChannelItem({ source: "WeChat: K", source_key: "wechat:k" }), true);
	assert.equal(round.isChannelItem({ source: "Gmail", source_key: "gmail:inbox" }), true);
	assert.equal(round.isChannelItem({ source: "Feishu meeting", source_key: "feishu-meeting:x" }), true);
	assert.equal(round.isChannelItem({ source: "health", source_key: "health:sources" }), false);
	assert.equal(round.isChannelItem({ source: "learn", source_key: "" }), false);
	assert.equal(round.isChannelItem({ source: "4u", source_key: "line:kestrel" }), false);
});

test("a session cannot write a health item through the foryou tool path (addItem); its own notes are fine", () => {
	const dir = tmp();
	assert.equal(addItem({ text: "fake alert", source: "health" }, dir), undefined);
	assert.ok(addItem({ text: "Read later: X", source: "learn" }, dir));
	db.closeDb(dir);
});

test("an item row has no card columns any more; an old db loses them on open, rows kept", () => {
	const dir = tmp();
	const old = new DatabaseSync(join(dir, "foryou.db"));
	old.exec(`CREATE TABLE items(id TEXT PRIMARY KEY, title TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open', urgency INTEGER NOT NULL DEFAULT 0, draft TEXT NOT NULL DEFAULT '',
		owner TEXT NOT NULL DEFAULT '', owner_cwd TEXT NOT NULL DEFAULT '', source TEXT NOT NULL DEFAULT '', source_key TEXT NOT NULL DEFAULT '', source_keys TEXT NOT NULL DEFAULT '[]',
		who TEXT NOT NULL DEFAULT '', verb TEXT NOT NULL DEFAULT '', refs TEXT NOT NULL DEFAULT '[]', created TEXT NOT NULL, closed TEXT NOT NULL DEFAULT '', closed_why TEXT NOT NULL DEFAULT '',
		updated TEXT NOT NULL DEFAULT '', why TEXT NOT NULL DEFAULT '', action TEXT NOT NULL DEFAULT '', how_to_read TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '', prepared_at TEXT NOT NULL DEFAULT '', extra TEXT NOT NULL DEFAULT '{}');
		INSERT INTO items(id,title,source,created,why) VALUES('a','kept','learn','2026-11-01T00:00:00Z','old why');`);
	old.close();
	const cols = db.db(dir).prepare("PRAGMA table_info(items)").all().map(c => c.name);
	for (const c of ["draft", "why", "action", "how_to_read", "note", "prepared_at"]) assert.ok(!cols.includes(c), c);
	assert.equal(db.getItem("a", dir).title, "kept");
	db.closeDb(dir);
});

// brook 2026-12-05 (item 5): "One-time migration on foryou.db: merge duplicate open/recent items (pi 1.x broke tests, 4u
// model step failed, line note x7 on 11-21) into one per key; close Mac load items as 'check removed'; health items
// whose check still fails stay open as one."
test("migration: old alert keys become health keys, duplicates merge into one (count), Mac load closes as 'check removed'", () => {
	const dir = tmp();
	const old = new DatabaseSync(join(dir, "foryou.db"));
	old.exec(`CREATE TABLE items(id TEXT PRIMARY KEY, title TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open', urgency INTEGER NOT NULL DEFAULT 0,
		owner TEXT NOT NULL DEFAULT '', owner_cwd TEXT NOT NULL DEFAULT '', source TEXT NOT NULL DEFAULT '', source_key TEXT NOT NULL DEFAULT '', source_keys TEXT NOT NULL DEFAULT '[]',
		who TEXT NOT NULL DEFAULT '', verb TEXT NOT NULL DEFAULT '', refs TEXT NOT NULL DEFAULT '[]', created TEXT NOT NULL, closed TEXT NOT NULL DEFAULT '', closed_why TEXT NOT NULL DEFAULT '',
		updated TEXT NOT NULL DEFAULT '', extra TEXT NOT NULL DEFAULT '{}');
		CREATE TABLE meta(k TEXT PRIMARY KEY, v TEXT);`);
	const add = (id, source, key, status, created) => old.prepare("INSERT INTO items(id,title,source,source_key,status,created) VALUES(?,?,?,?,?,?)").run(id, id, source, key, status, created);
	add("p1", "pix nightly", "pix-nightly-pi", "done", "2026-11-30T00:00:00Z"); add("p2", "pix nightly", "pix-nightly-pi", "open", "2026-12-05T00:00:00Z");
	add("m1", "4u", "alert:4u-model", "done", "2026-12-02T00:00:00Z"); add("m2", "4u", "alert:4u-model", "open", "2026-12-04T00:00:00Z");
	add("l1", "phi health", "health-load", "open", "2026-12-05T08:00:00Z"); add("l2", "phi health", "health-load", "open", "2026-12-05T09:00:00Z");
	for (let i = 0; i < 7; i++) add(`n${i}`, "4u", "line:mango", "done", `2026-11-21T0${i}:00:00Z`);
	add("c1", "WeChat: K", "wechat:k", "done", "2026-11-21T00:00:00Z"); add("c2", "WeChat: K", "wechat:k", "done", "2026-11-22T00:00:00Z");
	old.close();
	const open = db.openItems(dir);
	assert.deepEqual(open.map(i => [i.id, i.source, i.source_key]).sort(), [["m2", "health", "health:4u-model"], ["p2", "health", "health:pi-bump"]]);
	assert.equal(open.find(i => i.id === "p2").extra.count, 2);
	const all = db.allItems(dir);
	assert.deepEqual(all.filter(i => i.source_key === "line:mango").map(i => i.extra.count), [7], "line notes x7 -> one");
	assert.deepEqual(all.filter(i => /^l/.test(i.id)).map(i => i.closed_why), ["check removed", "check removed"], "Mac load: closed");
	assert.equal(all.filter(i => i.source_key === "wechat:k").length, 2, "chat items are never merged");
	db.closeDb(dir);
});
