// @area health @speed commit
// 2026-12-25: a Pi left open on a release that was since deleted took 36 of the shared health turns in a day; its background work could
// not start, so Health's data went stale. Rule: a session whose own code folder is gone leaves the turn to another session.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.PHI_HOME = mkdtempSync(join(tmpdir(), "deleted-release-"));
const { healthRun } = await import("../../plugins/health/runner.ts"), { kvGet } = await import("../../plugins/shared/phidb.ts");

test("a session whose code folder is gone does not take the health turn, also when forced", async () => {
	for (const force of [false, true]) assert.equal(await healthRun({ folder: join(process.env.PHI_HOME, "gone"), force }), undefined);
	assert.equal(kvGet("health-run-at", 0), 0, "the turn is still free");
});
