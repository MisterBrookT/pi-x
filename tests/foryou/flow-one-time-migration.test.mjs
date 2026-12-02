// @area 4u @speed commit
// @passes-on-base coverage test of existing code (migrate1120 had none); no behavior changed
// brook 11-20 (minimal data model): "one time, fold the old 4u side files into foryou.db / config.json, then move every
// old file into legacy-<date>/". Cursors carry over exactly (no message forwarded twice); a second run does nothing.
// Test added 2026-12-01 (nightly coverage under the floor: this module had no test).
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { migrate1120 } from "../../plugins/foryou/migrate-1120.ts";
import { getCursor, getMeta } from "../../plugins/foryou/db.ts";

test("migrate1120: cursors, meta and rules move into foryou.db/config.json, old files go to legacy-<date>/, once", () => {
	const d = mkdtempSync(join(tmpdir(), "fy-mig-"));
	writeFileSync(join(d, "state.json"), JSON.stringify({ "wechat:a": "m9", "wechat:a@t": "2026-11-19 10:00", "wechat:a#seen": "m8", "@tick": "7", "wechat#errors": "2", parityDay: "2026-11-19", junk: "x" }));
	writeFileSync(join(d, "rules.json"), JSON.stringify({ mute: ["spam"] }));
	writeFileSync(join(d, "config.json"), JSON.stringify({ rules: { keep: ["boss"] } }));
	writeFileSync(join(d, "filter-review.json"), JSON.stringify({ last: "r1" }));
	writeFileSync(join(d, "memory-seen.json"), JSON.stringify({ at: "t1" }));
	writeFileSync(join(d, "live.json"), "{}"); writeFileSync(join(d, "config.json.bak"), "{}");
	const r = migrate1120(d, new Date("2026-11-20T00:00:00Z"));
	assert.equal(r.cursors, 1);
	assert.deepEqual({ ...getCursor("wechat:a", d) }, { ...getCursor("wechat:a", d), id: "m9", time: "2026-11-19 10:00", seen: "m8" });
	assert.equal(getMeta("tick", d), "7"); assert.equal(getMeta("wechat_errors", d), "2"); assert.equal(getMeta("parity_day", d), "2026-11-19");
	assert.equal(getMeta("review", d), "r1"); assert.equal(getMeta("memory_seen", d), "t1");
	assert.deepEqual(JSON.parse(readFileSync(join(d, "config.json"), "utf8")).rules, { mute: ["spam"], keep: ["boss"] });
	assert.equal(r.legacy, join(d, "legacy-2026-11-20"));
	for (const f of ["state.json", "rules.json", "live.json", "config.json.bak"]) { assert.ok(!existsSync(join(d, f)), f); assert.ok(existsSync(join(r.legacy, f)), f); }
	assert.ok(existsSync(join(d, "config.json")), "the live config stays");
	assert.equal(migrate1120(d), undefined, "second run does nothing");
});
