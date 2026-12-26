// @area health @speed commit
// @passes-on-base tools 2026-12-26: only stops using the deleted question/behavior.ts; what it checks is unchanged
// brook 11-06: safe defaults; edits apply live (no restart).
// brook 11-09: "make our whole mechanism more simple", "these all should be in one place".
// brook 12-06 (config PR 2): knobs are nested typed keys in ~/.phi/config.json with fixed value sets; config.json is
// hand-edited only, so the weekly-time command no longer writes it.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { setKnobs, tempKnobsHome } from "../helpers/knobs-file.mjs";
tempKnobsHome();
const { readConfig, configDefaults, configPath } = await import("../../plugins/core/config.ts");
const { leaves } = await import("../../plugins/core/config-schema.ts");
const { WAIT_CHECKS } = await import("../../plugins/shared/tracker.ts");
const sh = s => Date.parse(s + "+08:00");

test("brook 11-09 'what these shit mean... simplify': the base knobs are health, ui, reload, subagents (a plugin adds its own)", () => {
	const knobs = leaves().filter(l => l.path.startsWith("knobs.")).map(l => l.path);
	for (const k of ["knobs.health.evening.from", "knobs.health.evening.until", "knobs.health.days", "knobs.ui.aboveInput", "knobs.ui.footer", "knobs.reload.afterDeploy", "knobs.subagents.closeAfterSeconds"]) assert.ok(knobs.includes(k), k);
});

test("no file: every knob is its default", () => {
	setKnobs(undefined);
	assert.deepEqual(readConfig().knobs, configDefaults().knobs);
});