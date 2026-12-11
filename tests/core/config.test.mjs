// @area health @speed commit
// brook 11-06: safe defaults; edits apply live (no restart).
// brook 11-09: "make our whole mechanism more simple", "these all should be in one place".
// brook 12-06 (config PR 2): knobs are nested typed keys in ~/.phi/config.json with fixed value sets; config.json is
// hand-edited only, so Settings > Behavior and the weekly-time command no longer write it.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { setKnobs, tempKnobsHome } from "../helpers/knobs-file.mjs";
tempKnobsHome();
const { readConfig, configDefaults, configPath } = await import("../../plugins/core/config.ts");
const { leaves } = await import("../../plugins/core/config-schema.ts");
const { WAIT_CHECKS } = await import("../../plugins/shared/tracker.ts");
const FR = await import("../../plugins/foryou/filter-review.ts");
const { loadConfig } = await import("../../plugins/health/rules.ts");
const { behavior, behaviorHub } = await import("../../plugins/question/behavior.ts");
const sh = s => Date.parse(s + "+08:00");


test("an edit applies live to each reader: weekly review, evening hours", () => {
	setKnobs({ health: { evening: { from: "21:30", until: "07:00" } }, "4u": { weeklyAt: { day: "Mon", time: "09:00" } } });
	assert.equal(FR.reviewDue({}, sh("2026-11-09T09:01:00")), true, "Mon 09:00 weekly"); assert.equal(FR.reviewDue({}, sh("2026-11-08T20:01:00")), false);
	assert.deepEqual(loadConfig().evening, ["21:30", "07:00"]);
	// brook 11-09: wait checks hardcoded at 30, 60 min, then the agent picks.
	assert.deepEqual([...WAIT_CHECKS], [30, 60], "after the listed checks the agent picks");
});

test("brook 12-06: Settings > Behavior shows the knob; a tap is refused, config.json is hand-edited only", async () => {
	setKnobs({ subagents: { closeAfterSeconds: 12 } });
	assert.equal(behavior("subagentCloseSeconds"), 12);
	const r = await behaviorHub()({}).route("POST", "/api/behavior", async () => ({ key: "subagentCloseSeconds", value: 10 }));
	assert.equal(r.status, 409); assert.match(r.body.error, /config\.json/);
	assert.equal(behavior("subagentCloseSeconds"), 12, "nothing written");
	assert.equal(FR.setScheduleAt, undefined, "no weekly-time command writing config.json");
	setKnobs(undefined); assert.equal(existsSync(configPath()), false);
});
