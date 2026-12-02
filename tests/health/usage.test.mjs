// @area health @speed commit
// brook 2026-11-20: "CPU/memory monitor: each Pix (pi) process records its own CPU % and memory (RSS, heap) into pix.db log,
// e.g. once a minute, with session id/name and cwd ... Keep ~7 days (prune with the existing prune)."
import test from "node:test";
import assert from "node:assert/strict";
import { createJiti } from "jiti";
import { mkdtempSync } from "node:fs";
process.env.PIX_HOME = mkdtempSync("/tmp/pix-usage-");
const jiti = createJiti(import.meta.url);
const u = await jiti.import("../../plugins/health/usage.ts");
const db = await jiti.import("../../plugins/core/pixdb.ts");

test("a sample row has cpu %, rss, heap, session, name, cwd", () => {
	let cpu = { user: 0, system: 0 }, t = 0;
	const s = u.usageSampler(() => cpu, () => ({ rss: 200 * 1048576, heapUsed: 50 * 1048576 }), () => t);
	cpu = { user: 300_000, system: 200_000 }; t = 1000; // 0.5 s CPU in 1 s wall
	u.recordUsage(s(), { session: "abc", name: "pix work", cwd: "/w" });
	const [r] = db.logRead("proc-usage");
	assert.equal(r.data.cpu, 50); assert.equal(r.data.rss, 200); assert.equal(r.data.heap, 50);
	assert.equal(r.data.session, "abc"); assert.equal(r.data.name, "pix work"); assert.equal(r.data.cwd, "/w"); assert.equal(r.data.pid, process.pid);
});
test("prune drops usage rows older than 7 days, keeps other kinds", () => {
	const old = Date.now() - 8 * 86400_000;
	u.recordUsage({ cpu: 1, rss: 1, heap: 1 }, { session: "old" }, old);
	db.logAdd("health", { x: 1 }, old);
	db.prune();
	assert.deepEqual(db.logRead("proc-usage").map(r => r.data.session), ["abc"]);
	assert.equal(db.logRead("health").length, 1);
});
