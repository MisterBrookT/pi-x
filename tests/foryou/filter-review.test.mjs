// @area 4u @speed commit
// brook 11-08: weekly filter review. Ask once when (a card); then at that weekday+time one card with what the filter
// forwarded or dropped that week, per chat, with its rule, so he keeps or changes each.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tempKnobsHome } from "../helpers/knobs-file.mjs";
tempKnobsHome(); // never write brook's real ~/.pix/knobs.json (a test set his weekly review to Mon 09:00)
const { lastSlot, parseAt, readSchedule, reviewDue, setScheduleAt, weekCard, weekSummary, markReviewed } = await import("../../plugins/foryou/filter-review.ts");
// , readSchedule, reviewDue, setScheduleAt, weekCard, weekSummary, markReviewed } from "../../plugins/foryou/filter-review.ts";
import { setRule } from "../../plugins/foryou/filtered.ts";
import * as db from "../../plugins/foryou/db.ts";

const dir = () => mkdtempSync(join(tmpdir(), "fy-frev-"));

test("parseAt takes a weekday and HH:MM", () => {
	assert.equal(parseAt("monday 9:05"), "Mon 09:05");
	assert.equal(parseAt("Sun 20:00"), "Sun 20:00");
	assert.equal(parseAt("someday 9:00"), undefined);
	assert.equal(parseAt("Mon 25:00"), undefined);
});

test("due once at the picked weekday and time (Shanghai), not again until next week", () => {
	const d = dir();
	assert.equal(reviewDue(readSchedule(d), Date.parse("2026-11-07T12:01:00Z")), true, "no schedule: the default Sat 20:00 applies (brook 11-09)");
	setScheduleAt("Mon 09:00", d);
	const mon9 = Date.parse("2026-11-09T01:00:00Z"); // Mon 09:00 Shanghai
	assert.equal(lastSlot("Mon 09:00", mon9 + 60_000), mon9);
	assert.equal(reviewDue(readSchedule(d), mon9 - 60_000), false, "Sunday night: not yet (last week's slot is over a day old)");
	assert.equal(reviewDue(readSchedule(d), mon9 + 60_000), true);
	markReviewed(d, mon9 + 60_000);
	assert.equal(reviewDue(readSchedule(d), mon9 + 3 * 3_600_000), false, "done this week");
	assert.equal(reviewDue(readSchedule(d), mon9 + 7 * 86_400_000 + 60_000), true, "next Monday");
});

test("the week card lists each chat's forwarded/dropped count and rule", () => {
	const d = dir(), now = Date.parse("2026-11-09T01:00:00Z"), at = h => new Date(now - h * 3_600_000).toISOString();
	// brook 11-20 (2026-11-20) "redesign the 4u data model to be minimal": rounds + messages in foryou.db, not judgments.jsonl.
	const j = (h, key, src, pass) => { const r = db.startRound(d); db.saveMessages([{ id: "m" + r, source: src, sourceKey: key, time: "", sender: "x", text: "t", verdict: pass ? "pass" : "drop" }], r, d); db.db(d).prepare("UPDATE rounds SET started=? WHERE id=?").run(at(h), r); };
	j(1, "wechat:a", "Group A", false); j(2, "wechat:a", "Group A", false); j(3, "wechat:a", "Group A", true); j(5, "wechat:b", "Bob", true); j(200, "wechat:c", "Old", false);
	setRule("wechat:b", "show", d);
	const w = weekSummary(d, now);
	assert.deepEqual(w.map(c => [c.source, c.passed, c.dropped, c.rule]), [["Group A", 1, 2, undefined], ["Bob", 1, 0, "show"]], "older than 7 days left out");
	const c = weekCard(w);
	assert.match(c.title, /^Weekly review: 2 forwarded, 2 dropped$/);
	assert.match(c.prepared, /Group A: 1 forwarded, 2 dropped \(filter decides\)\nBob: 1 forwarded, 0 dropped \(always show\)/);
	assert.deepEqual(c.choices.map(x => x.label), ["Keep all rules", "Change some"]);
});

