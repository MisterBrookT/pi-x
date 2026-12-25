// @area health @speed commit
// 2026-12-25: phi's release job could stop without anyone being told. Rule: phi writes kv release-checked = {at, repo} when a
// check ends normally; none for 30 min of awake time alerts phi once per outage, and once when checks are back.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.PHI_HOME = mkdtempSync(join(tmpdir(), "release-checks-"));
const { applyResults, checkRelease, checkReleaseChecks, HEALTH } = await import("../../plugins/health/runner.ts");
const { readWakeMs } = await import("../../plugins/health/resources.ts");
const { deliverAlert } = await import("../../plugins/chat/alert.ts");

const MIN = 60_000, HOUR = 60 * MIN, T = Date.parse("2026-12-25T12:00:00Z"), repo = "/work/phi";
const check = (at, now, o = {}) => checkReleaseChecks({ last: { at, repo }, wokeAt: T - 100 * HOUR, fetchFails: 0, ...o }, now);

test("stopped after 30 min awake; the text has no age and names the log and the checkout", () => {
	assert.deepEqual(check(T, T + 30 * MIN), {});
	const r = check(T, T + 31 * MIN);
	assert.match(r.fail, /no release check has finished for over 30 min.*release\.log.*\/work\/phi$/); assert.equal(r.run, String(T));
	assert.deepEqual(check(T, T + 9 * HOUR), r, "the same alert later in the outage");
	assert.deepEqual(checkReleaseChecks({ last: { at: T, repo, building: "abc" }, wokeAt: 0, fetchFails: 0 }, T + 31 * MIN), r, "`building` changes nothing");
});

test("no value, or one that cannot be read, is unknown", () => {
	for (const last of [undefined, "", "x", {}, { at: "soon" }, { at: NaN }]) assert.deepEqual(checkReleaseChecks({ last, wokeAt: 0, fetchFails: 0 }, T), { skip: true });
});

test("2 h of sleep is not an outage: unknown until 30 min after the wake, then stopped", () => {
	const wokeAt = T + 2 * HOUR;
	assert.deepEqual(check(T, wokeAt + MIN, { wokeAt }), { skip: true });
	assert.ok(check(T, wokeAt + 31 * MIN, { wokeAt }).fail);
	assert.deepEqual(check(wokeAt + MIN, wokeAt + 2 * MIN, { wokeAt }), {});
});

test("failing fetches: only their own alert, and its text does not change with the count", () => {
	assert.deepEqual(check(T, T + HOUR, { fetchFails: 5 }), { skip: true }); assert.ok(check(T, T + HOUR, { fetchFails: 4 }).fail);
	assert.equal(checkRelease({ fetchFails: 5, deployFailed: "" }).fail, checkRelease({ fetchFails: 90, deployFailed: "" }).fail);
});

test("phi is told once per outage and once when checks are back, also with a sleep in the outage", async () => {
	const root = join(process.env.PHI_HOME, "chat"), dir = join(root, "phi"); mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, "me.json"), JSON.stringify({ name: "phi", cwd: "/work/phi", pid: process.pid, session: "s1", at: Date.now(), status: "idle", doing: "" }));
	const said = [];
	const scan = async (at, now, o) => { await applyResults([{ id: "release-checks", ...check(at, now, o) }], async r => { assert.equal(r.from, HEALTH); const a = await deliverAlert(r, { root, now, launch: async () => {} }); if (a.status === "sent" || a.status === "fixed") said.push(a.status); }, () => ({ lead: "phi", repos: {}, checks: { "release-checks": "phi" }, skip: [], atOnce: 1 })); };
	await scan(T, T + 10 * MIN); assert.deepEqual(said, []);
	for (let m = 40; m <= 10 * 60; m += 10) await scan(T, T + m * MIN);
	assert.deepEqual(said, ["sent"], "57 scans over 9 hours");
	const wokeAt = T + 12 * HOUR; await scan(T, wokeAt + MIN, { wokeAt });
	assert.deepEqual(said, ["sent"], "a wake is not a recovery");
	await scan(T, wokeAt + 40 * MIN, { wokeAt }); assert.deepEqual(said, ["sent"], "still the same outage");
	const back = T + 13 * HOUR; await scan(back, back + MIN, { wokeAt }); await scan(back, back + 11 * MIN, { wokeAt });
	assert.deepEqual(said, ["sent", "fixed"]);
	await scan(back, back + HOUR, { wokeAt }); assert.deepEqual(said, ["sent", "fixed", "sent"], "a new outage is told again");
});

test("the wake time is read from macOS", { skip: process.platform !== "darwin" && "macOS only" }, () => {
	const w = readWakeMs(); assert.ok(w > Date.parse("2020-01-01") && w <= Date.now(), String(w));
});
