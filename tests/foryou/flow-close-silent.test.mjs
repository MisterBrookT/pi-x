// @area 4u @speed commit
// @passes-on-base setup only: an unused empty inbox.jsonl is no longer written (old-file migration deleted)
// brook 11-09: "tapping x on a 4u row must NOT send a '[decision] brook removed it...' message into the 4u chat". It closes
// silently; the item is closed with why "brook ×" in foryou.db (decisions.jsonl is gone, brook 11-20 (2026-11-20): "redesign the 4u data model to be minimal ... 4u keeps state in exactly TWO places: foryou.db and config.json".). The Saturday weekly
// review reads those closes to tune the filter ("he keeps dropping X from Y, so stop forwarding it").
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tempKnobsHome } from "../helpers/knobs-file.mjs";

const fresh = () => { const d = mkdtempSync(join(tmpdir(), "fy-x-")); mkdirSync(join(d, "memory")); return d; };
const db = await import("../../plugins/foryou/db.ts");
const log = d => db.closedByBrook("2000", d);


test("x on a live ask: closed silently as a brook close in foryou.db", async t => {
	tempKnobsHome(t);
	const { addLive, dropLive } = await import("../../plugins/foryou/live-strip.ts");
	const d = fresh(), a = addLive(d, { source: "WeChat: Noel", sourceKey: "wechat:k", why: "Noel asks for the CSV" });
	dropLive(a.id, d, Date.now(), true);
	const L = log(d);
	assert.equal(L.length, 1);
	assert.equal(L[0].source_key, "wechat:k"); assert.equal(L[0].closed_why, "brook ×"); assert.equal(L[0].id, a.id);
});

test("weekly review reads brook's closes: 'he keeps closing X from Y'", async t => {
	tempKnobsHome(t);
	const { weekCard, weekClosed } = await import("../../plugins/foryou/filter-review.ts");
	const d = fresh(), now = Date.now();
	let n = 0;
	const line = (k, s, days) => { const it = db.insertItem({ title: "t", source: s, sourceKey: k }, d); db.db(d).prepare("UPDATE items SET status='done', closed=?, closed_why='brook ×' WHERE id=?").run(new Date(now - days * 864e5 + n++).toISOString(), it.id); };
	line("wechat:k", "WeChat: Noel", 1); line("wechat:k", "WeChat: Noel", 2); line("wechat:k", "WeChat: Noel", 3); line("feishu:a", "Feishu: A", 1); line("feishu:old", "Feishu: Old", 10);
	const c = weekClosed(d, now);
	assert.deepEqual(c.map(x => [x.sourceKey, x.closed]), [["wechat:k", 3], ["feishu:a", 1]], "last 7 days, most closed first");
	const card = weekCard([], c);
	assert.match(card.prepared, /WeChat: Noel: closed 3/);
});
