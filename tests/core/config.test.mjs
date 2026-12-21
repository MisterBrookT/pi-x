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
const { host } = await import("../../plugins/health/host.ts");
const { loadConfig } = await import("../../plugins/health/rules.ts");
const { behavior, behaviorHub } = await import("../../plugins/question/behavior.ts");


test("an edit applies live to each reader: evening hours", () => {
	setKnobs({ health: { evening: { from: "21:30", until: "07:00" } } });
	assert.deepEqual(loadConfig(host({}).knobs()).evening, ["21:30", "07:00"]);
	// The shared clock waits 30 minutes before each of its two automatic checks.
	assert.deepEqual([...WAIT_CHECKS], [30, 30]);
});

test("brook 12-06: Settings > Behavior shows the knob; a tap is refused, config.json is hand-edited only", async () => {
	setKnobs({ subagents: { closeAfterSeconds: 12 } });
	assert.equal(behavior("subagentCloseSeconds"), 12);
	const r = await behaviorHub()({}).route("POST", "/api/behavior", async () => ({ key: "subagentCloseSeconds", value: 10 }));
	assert.equal(r.status, 409); assert.match(r.body.error, /config\.json/);
	assert.equal(behavior("subagentCloseSeconds"), 12, "nothing written");
	setKnobs(undefined); assert.equal(existsSync(configPath()), false);
});
