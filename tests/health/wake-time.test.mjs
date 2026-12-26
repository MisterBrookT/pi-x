// @area health @speed commit @mac
// 2026-12-25: the release-checks alert counts awake time only, from the wake time macOS reports.
import test from "node:test";
import assert from "node:assert/strict";
import { readWakeMs } from "../../plugins/health/resources.ts";

test("the wake time is read from macOS", () => {
	const w = readWakeMs(); assert.ok(w > Date.parse("2020-01-01") && w <= Date.now(), String(w));
});

// Nightly 2026-12-26: GitHub's Mac had never slept, and the wake time was 0.
test("a Mac that has not slept counts from its start; without either value it is 0", () => {
	const mac = values => name => { if (!(name in values)) throw new Error("unknown oid"); return values[name]; }, boot = "{ sec = 1798000000, usec = 5 } Sun Dec 20 12:00:00 2026";
	assert.equal(readWakeMs(mac({ "kern.waketime": "{ sec = 0, usec = 0 } Thu Jan  1 00:00:00 1970", "kern.boottime": boot })), 1798000000_000);
	assert.equal(readWakeMs(mac({ "kern.waketime": "{ sec = 1798300000, usec = 7 }", "kern.boottime": boot })), 1798300000_000);
	assert.equal(readWakeMs(mac({})), 0);
});
