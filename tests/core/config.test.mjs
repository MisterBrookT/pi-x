// @area health @speed commit
// @passes-on-base tools 2026-12-26: only stops using the deleted question/behavior.ts; what it checks is unchanged
// brook 11-06: safe defaults; edits apply live (no restart).
// brook 11-09: "make our whole mechanism more simple", "these all should be in one place".
// brook 12-06 (config PR 2): knobs are nested typed keys in ~/.phi/config.json with fixed value sets; config.json is
// hand-edited only, so the weekly-time command no longer writes it.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { setKnobs, tempKnobsHome } from "../helpers/knobs-file.mjs";
const home = tempKnobsHome();
const { readConfig } = await import("../../plugins/shared/config.ts");
const { WAIT_CHECKS } = await import("../../plugins/shared/tracker.ts");
const { loadConfig } = await import("../../plugins/health/rules.ts");


test("an edit applies live to each reader: evening hours", () => {
	setKnobs({ health: { evening: { from: "21:30", until: "07:00" } } });
	assert.deepEqual(loadConfig(readConfig().knobs.health).evening, ["21:30", "07:00"]);
	// The shared clock waits 30 minutes before each of its two automatic checks.
	assert.deepEqual([...WAIT_CHECKS], [30, 30]);
});

