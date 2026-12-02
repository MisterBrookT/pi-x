// @area 4u @speed commit
// @passes-on-base allOpen alias renamed to listItems (knip cleanup)
// brook 11-20 (2026-11-20): "SQLite store via node:sqlite at ~/.pix/proactive/foryou.db ... strip = items where open.
// Remove the old inbox.jsonl list as source of truth and live.json as separate store; migrate the currently-open old
// items + live rows ... Keep the 4u tool API (foryou list/add/update/remove) working on the new store.
// One knob: a single round every 10 min ... one model call per round with all new messages + current open items,
// returning add/merge(item_id)/update/close. Remove the 60s fast lane ... NO urgent exception."
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const tmp = () => mkdtempSync(join(tmpdir(), "fydb-"));
const db = await import("../../plugins/foryou/db.ts");
const items = await import("../../plugins/foryou/items.ts");
const live = await import("../../plugins/foryou/live-strip.ts");
const round = await import("../../plugins/foryou/round.ts");
const list = await import("../../plugins/foryou/for-you-list.ts");

test("migration: open inbox items and live rows become items; the old files are untouched", () => {
	const dir = tmp();
	const inbox = [
		{ id: "a1", at: "2026-11-01T00:00:00Z", title: "old open", source: "4u chat", sourceKey: "", status: "pending" },
		{ id: "a2", at: "2026-11-01T00:00:00Z", title: "old done", source: "x", sourceKey: "wechat:x", status: "pending" },
		{ id: "a2", status: "done" },
	].map(x => JSON.stringify(x)).join("\n") + "\n";
	writeFileSync(join(dir, "inbox.jsonl"), inbox);
	const lv = JSON.stringify([{ id: "l1", at: "2026-11-20T00:00:00Z", source: "WeChat: K", sourceKey: "wechat:k", why: "K asks", gist: "asks for CSV", who: "K" }]);
	writeFileSync(join(dir, "live.json"), lv);
	const open = db.openItems(dir).map(i => i.id).sort();
	assert.deepEqual(open, ["a1", "l1"]);
	assert.equal(readFileSync(join(dir, "inbox.jsonl"), "utf8"), inbox);
	assert.equal(readFileSync(join(dir, "live.json"), "utf8"), lv);
	// strip = items where open: one list with both
	assert.deepEqual(list.forYouRows(dir).map(r => r.id).sort(), ["a1", "l1"]);
	db.closeDb(dir);
});

test("tool API: add / update / remove / restore on the db, nothing written to inbox.jsonl", () => {
	const dir = tmp();
	const it = items.addItem({ text: "Reply to Noel", source: "WeChat: Noel", sourceKey: "wechat:k" }, dir);
	assert.ok(items.listItems(dir).some(x => x.id === it.id));
	assert.ok(items.updateItem(it.id, "Reply to Noel today", dir));
	assert.equal(db.getItem(it.id, dir).title, "Reply to Noel today");
	assert.ok(items.removeItem(it.id, "done", dir));
	assert.equal(db.openItems(dir).length, 0);
	assert.ok(items.restoreItem(it.id, dir));
	assert.equal(db.openItems(dir).length, 1);
	assert.equal(existsSync(join(dir, "inbox.jsonl")), false);
	assert.equal(existsSync(join(dir, "live.json")), false);
	db.closeDb(dir);
});

test("live rows are items: one per chat, close drops it, restore brings it back", () => {
	const dir = tmp();
	const a = live.addLive(dir, { source: "WeChat: K", sourceKey: "wechat:k", why: "K asks", gist: "asks for CSV" });
	live.addLive(dir, { source: "WeChat: K", sourceKey: "wechat:k", why: "K again", gist: "asks again" });
	assert.equal(live.readLive(dir).length, 1);
	assert.ok(live.dropLive(a.id, dir));
	assert.equal(live.readLive(dir).length, 0);
	assert.ok(live.restoreLive(a.id, dir));
	assert.equal(live.readLive(dir).length, 1);
	db.closeDb(dir);
});

test("round: one verdict adds, merges, updates, closes; every message is logged with its verdict", () => {
	const dir = tmp();
	const old = db.insertItem({ title: "Noel asks for CSV", source: "WeChat: Noel", sourceKey: "wechat:k" }, dir);
	const gone = db.insertItem({ title: "Lee asks for slides", source: "Feishu: Lee", sourceKey: "feishu:l" }, dir);
	const batches = [
		{ source: "WeChat: Noel", sourceKey: "wechat:k", fresh: [{ id: "m1", time: "t", sender: "Noel", text: "the Oct one pls" }], context: [] },
		{ source: "Feishu: Ann", sourceKey: "feishu:a", fresh: [{ id: "m2", time: "t", sender: "Ann", text: "can you review my PR today?" }, { id: "m3", time: "t", sender: "Ann", text: "lol" }], context: [] },
	];
	const prompt = round.roundPrompt({ me: "brook", memory: "", batches, open: db.openItems(dir), now: "now" });
	assert.match(prompt, new RegExp(old.id)); assert.match(prompt, /\[m2\]/);
	const v = round.parseRound(JSON.stringify({ add: [{ title: "Ann asks for a PR review today", source_key: "feishu:a", msg_ids: ["m2"], urgent: true }], merge: [{ item_id: old.id, msg_ids: ["m1"] }], update: [{ item_id: old.id, title: "Noel asks for the October CSV" }], close: [{ item_id: gone.id, why: "brook sent them" }] }));
	const rid = db.startRound(dir);
	const r = round.applyRound(v, batches, rid, dir);
	assert.deepEqual(r, { added: 1, merged: 1, closed: 1, passed: 2, dropped: 1, lineOps: [] });
	const open = db.openItems(dir);
	assert.equal(open.length, 2);
	assert.equal(db.getItem(old.id, dir).title, "Noel asks for the October CSV");
	assert.equal(open.find(i => i.source_key === "feishu:a").urgency, 1);
	const msgs = db.db(dir).prepare("SELECT id, verdict FROM messages ORDER BY id").all().map(x => `${x.id}:${x.verdict}`);
	assert.deepEqual(msgs, ["m1:pass", "m2:pass", "m3:drop"]);
	db.endRound(rid, { sources_read: 2, msgs_read: 3, items_open: 2, errors: [], model: "m", model_ms: 5, prompt_chars: prompt.length, ...r }, dir);
	assert.equal(db.lastRounds(1, dir)[0].added, 1);
	db.closeDb(dir);
});

test("health: a source failing with no good read for over 1 h is flagged; one that recovered is not", () => {
	const dir = tmp(), now = Date.parse("2026-11-20T12:00:00Z");
	db.sourceOk("wechat:a", "WeChat: A", dir, "2026-11-20T10:00:00Z");
	db.sourceFailed("wechat:a", "WeChat: A", "boom", dir, "2026-11-20T11:50:00Z");
	db.sourceFailed("feishu:b", "Feishu: B", "x", dir, "2026-11-20T11:00:00Z");
	db.sourceOk("feishu:b", "Feishu: B", dir, "2026-11-20T11:55:00Z");
	const s = db.staleSources(dir, now);
	assert.equal(s.length, 1); assert.match(s[0].text, /WeChat: A: no good read for 2 h/);
	db.closeDb(dir);
});

test("the daemon has one path: no fast lane, no docs watch, no filter/judge model calls, no keyword exception", () => {
	const src = readFileSync(new URL("../../plugins/foryou/daemon.ts", import.meta.url), "utf8");
	assert.doesNotMatch(src, /fastSources|fastSec|watchDocs|filterPrompt|judgePrompt|mustPass/);
	assert.doesNotMatch(src, /马上|urgent\|/);
	assert.match(src, /roundPrompt/);
});

// brook 11-20 follow-up (2026-11-20): "Fields: do not drop data. items must keep why, howToRead, draft (prepared) —
// draft was in the agreed schema. Restore thread pages and the mention prompt."
test("fields kept: why, howToRead, prepared draft and notes survive migration and show in thread + mention", async () => {
	const dir = tmp();
	writeFileSync(join(dir, "inbox.jsonl"), JSON.stringify({ id: "f1", at: "2026-11-01T00:00:00Z", title: "Noel check", why: "She waits for your OK", action: "Check settings", howToRead: "HOW", prepared: "Draft: ok", preparedAt: "2026-11-02T00:00:00Z", note: "- 2026-11-03: looked it up", source: "Feishu: K", sourceKey: "feishu:k", refs: [], status: "pending" }) + "\n");
	const it = db.getItem("f1", dir);
	assert.equal(it.why, "She waits for your OK"); assert.equal(it.how_to_read, "HOW"); assert.equal(it.draft, "Draft: ok"); assert.equal(it.note, "- 2026-11-03: looked it up"); assert.equal(it.action, "Check settings");
	const { forYouView } = await import("../../plugins/foryou/proactive-store.ts");
	const v = forYouView(dir).pending.find(i => i.id === "f1");
	assert.deepEqual(v.thread.map(e => e.kind), ["source", "prepared", "note"]);
	const { expandForYou } = await import("../../plugins/foryou/foryou-mention.ts");
	assert.match(expandForYou("@foryou:f1", "s", dir), /HOW[\s\S]*/);
	assert.match(expandForYou("@foryou:f1", "s", dir), /She waits for your OK/);
	db.closeDb(dir);
});
