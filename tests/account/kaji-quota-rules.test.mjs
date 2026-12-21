// @area models @speed commit
// brook 2026-12-14: "phi-personal: depend on the package (git dependency pinned to a sha, like @brooktang/pi-x), replace
// its copies of Kaji rules and its accounts-usage parsing with the package API; ... one source for each rule."
import "./phi-host.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { STALE_AFTER_MS } from "@brooktang/kaji-quota";
import { leftFromUsage, leftFromCodexUsage } from "../../plugins/account/accounts.ts";

test("Kaji's rules come from @brooktang/kaji-quota, pinned to a commit", () => {
	const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));
	assert.match(pkg.dependencies["@brooktang/kaji-quota"], /^git\+https:\/\/github\.com\/MisterBrookT\/kaji\.git#[0-9a-f]{40}$/);
	const src = readFileSync(new URL("../../plugins/account/accounts.ts", import.meta.url), "utf8");
	assert.doesNotMatch(src, /15 \* 60_000|100 - (w\.)?(utilization|used_percent|used)\b/, "no local copy of the stale or % left rule");
	assert.equal(STALE_AFTER_MS, 15 * 60_000);
});

test("the tighter window binds, and a tie goes to the 5-hour window, for both providers", () => {
	assert.deepEqual(leftFromUsage({ five_hour: { utilization: 50, resets_at: "a" }, seven_day: { utilization: 50, resets_at: "b" } }), { left: 50, resetsAt: "a", fiveHourLeft: 50, fiveHourResetsAt: "a", sevenDayLeft: 50, sevenDayResetsAt: "b" });
	assert.equal(leftFromCodexUsage({ rate_limit: { primary_window: { used_percent: 120 } } }).left, 0, "clamped at 0");
});
