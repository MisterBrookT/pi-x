// @area 4u @speed commit
// @passes-on-base setup only: an unused empty inbox.jsonl is no longer written (old-file migration deleted)
// brook 11-09: "tapping x on a 4u row must NOT send a '[decision] brook removed it...' message into the 4u chat". It closes
// silently with why "brook ×" in foryou.db.
import test from "node:test";
import { addLive } from "../helpers/fy-live.mjs";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tempKnobsHome } from "../helpers/knobs-file.mjs";

const fresh = () => { const d = mkdtempSync(join(tmpdir(), "fy-x-")); mkdirSync(join(d, "memory")); return d; };
const db = await import("../../plugins/foryou/db.ts");

test("x on a live ask: closed silently as a brook close in foryou.db", async t => {
	tempKnobsHome(t);
	const { dropLive } = await import("../../plugins/foryou/live-strip.ts");
	const d = fresh(), a = addLive(d, { source: "WeChat: Noel", sourceKey: "wechat:k", why: "Noel asks for the CSV" });
	dropLive(a.id, d, Date.now(), true);
	const L = db.recentClosed(1, d);
	assert.equal(L.length, 1);
	assert.equal(L[0].source_key, "wechat:k"); assert.equal(L[0].closed_why, "brook ×"); assert.equal(L[0].id, a.id);
});
