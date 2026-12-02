// @area health @speed commit
// brook 2026-11-23: /health measures, never judges or changes anything: sleep (the longest quiet stretch ending that day and
// starting before its 06:00), active time (dive-ins: messages under 10 min apart), free blocks (quiet >= 60 min in the
// day), messages after 22:00, rhythm (dive-ins and how long agents run alone after), rest days (< 2 h active). One row per
// day with an hour strip in plain symbols. No targets are built in.
import test from "node:test";
import assert from "node:assert/strict";
import { days, agentAlone, renderReport } from "../../plugins/health/report.ts";

const at = (day, h, m = 0) => new Date(2026, 10, day, h, m).getTime();

test("one day: sleep gap, active dive-ins, a free block, after-22 count; agents running alone after a dive-in", () => {
	const mine = [at(9, 23, 30), at(10, 8), at(10, 8, 5), at(10, 8, 9), at(10, 11), at(10, 11, 5), at(10, 22, 30)];
	const agent = [at(10, 8, 20), at(10, 8, 40), at(10, 9, 30)];
	const [d] = days({ mine, agent }, 1, at(10, 23, 59));
	assert.equal(d.sleep.to - d.sleep.from, (8 * 60 + 30) * 60_000, "23:30 to 08:00");
	assert.equal(d.dives.length, 3);
	assert.equal(d.activeMs, (9 + 10) * 60_000 + (5 + 10) * 60_000 + 10 * 60_000);
	assert.equal(d.blocks, 2, "08:09 to 11:00 and 11:05 to 22:30");
	assert.equal(d.after22, 1);
	// A short wake in the night: the longest stretch wins.
	const [w] = days({ mine: [at(9, 23), at(10, 4, 30), at(10, 4, 40), at(10, 10)], agent: [] }, 1, at(10, 23));
	assert.equal(w.sleep.to - w.sleep.from, (5 * 60 + 30) * 60_000, "23:00 to 04:30, longer than 04:40 to 10:00");
	assert.equal(agentAlone({ mine, agent }, d.dives)[0], 31 * 60_000, "08:09 to 08:40; 09:30 is after a 50 min agent silence");
});

test("report: one row per day with a 24-char hour strip, summary lines, no decoration glyphs, no targets", () => {
	const mine = [at(10, 9), at(10, 9, 5), at(11, 10)];
	const lines = renderReport({ mine, agent: [] }, 2, at(11, 23));
	const rows = lines.filter(l => /^(Tue|Wed) /.test(l));
	assert.equal(rows.length, 2);
	assert.match(rows[0], /^Tue 10\s+[█▄░]{24}\s/);
	for (const k of ["Sleep", "After 22", "Active", "Rhythm", "Blocks", "Rest"]) assert.ok(lines.some(l => l.startsWith(k)), k);
	assert.ok(!lines.join("\n").match(/[·•▸●]/), "plain symbols only");
	assert.ok(!/target|should|too (much|many|late)/i.test(lines.join("\n")), "measures only");
});
