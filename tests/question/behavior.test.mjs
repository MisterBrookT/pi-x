// @area tools @speed pr
// @passes-on-base tools 2026-12-26: only drops the page tests of the removed Behavior card; the tests that stay are unchanged
// tools 2026-12-26: Settings > Behavior is gone; its one value stays in ~/.phi/config.json. phi tests that its page has no card.
import test from "node:test";
import assert from "node:assert/strict";
import { setKnobs, tempKnobsHome } from "../helpers/knobs-file.mjs";
tempKnobsHome();
const { BROOK_ONLINE_MIN } = await import("../../plugins/shared/presence.ts");
const { subagentKnobs } = await import("../../plugins/subagents/defaults.ts");
const { readKnobs } = await import("../../plugins/shared/config.ts");

test("brook 11-11: no auto-pick timer; the 30-minute presence rule is fixed in code", () => { assert.equal(BROOK_ONLINE_MIN, 30); });

test("how long a finished subagent row stays still comes from config.json", () => {
	setKnobs(undefined); assert.equal(subagentKnobs(readKnobs()).closeAfterSeconds, 60);
	setKnobs({ subagents: { closeAfterSeconds: 300 } }); assert.equal(subagentKnobs(readKnobs()).closeAfterSeconds, 300);
	setKnobs(undefined);
});
