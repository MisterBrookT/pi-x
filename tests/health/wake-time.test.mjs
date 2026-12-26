// @area health @speed commit @mac
// @passes-on-base the macOS-only test only moved into its own @mac file (phi 2026-12-26); no behaviour changed
// 2026-12-25: the release-checks alert counts awake time only, from the wake time macOS reports.
import test from "node:test";
import assert from "node:assert/strict";
import { readWakeMs } from "../../plugins/health/resources.ts";

test("the wake time is read from macOS", () => {
	const w = readWakeMs(); assert.ok(w > Date.parse("2020-01-01") && w <= Date.now(), String(w));
});
