// @area health @speed commit
// hub 12-14: `memory` alerts on critical pressure, warn held ~15 min, one process +3 GB RSS in ~10 min, or swap +4 GB in ~30 min (not on swap used); closes after 3 good samples.
// 4u decision: and `disk` (below 15 GB free, hysteresis +2 GB) health checks with injected readers.
import test from "node:test";
import assert from "node:assert/strict";
const R = await import("../../plugins/health/resources.ts");
const { CHECKS } = await import("../../plugins/health/runner.ts");
const GB = 1024 ** 3;
const MIN = 60_000, T = 10 * MIN;
const ok = (i, x = {}) => ({ at: i * T, pressure: 1, swapUsed: 9 * GB, procs: [{ pid: 7, rss: GB, comm: "node" }], ...x });
const mem = () => { let st; return s => R.checkMemory({ read: () => s, state: () => st, save: x => { st = x; } }); };

test("memory noise: 9 GB swap, normal pressure, no growth never alerts", () => {
	const run = mem();
	for (let i = 0; i < 20; i++) assert.deepEqual(run(ok(i)), {});
});
test("memory: critical pressure alerts at once; 3 good samples close it", () => {
	const run = mem();
	assert.match(run(ok(0, { pressure: R.PRESSURE_CRITICAL })).fail, /critical/);
	for (let i = 1; i < R.MEMORY_SAMPLES; i++) assert.match(run(ok(i)).fail, /recovering/);
	assert.deepEqual(run(ok(R.MEMORY_SAMPLES)), {});
});
test("memory: warn pressure alerts only when held ~15 min", () => {
	const run = mem();
	for (let i = 0; i < R.WARN_SAMPLES - 1; i++) assert.deepEqual(run(ok(i, { pressure: 2 })), {});
	assert.deepEqual(run(ok(5)), {}); // a normal sample resets the streak
	for (let i = 0; i < R.WARN_SAMPLES - 1; i++) assert.deepEqual(run(ok(6 + i, { pressure: 2 })), {});
	const first = run(ok(9, { pressure: 2 })).fail;
	assert.match(first, /pressure warn/);
	assert.equal(run(ok(10, { pressure: 2 })).fail, first, "the text stays the same while warn holds (no counter: it would re-send every run)");
});
test("memory: one process growing > 3 GB in ~10 min is named", () => {
	const run = mem();
	assert.deepEqual(run(ok(0, { procs: [{ pid: 42, rss: GB, comm: "git" }] })), {});
	assert.match(run(ok(1, { procs: [{ pid: 42, rss: 5 * GB, comm: "git" }] })).fail, /pid 42 git at 5\.0 GB RSS, \+4\.0 GB/);
	const steady = mem(); // slow growth (2 GB per run) does not alert
	for (let i = 0; i < 5; i++) assert.deepEqual(steady(ok(i, { procs: [{ pid: 9, rss: (1 + 2 * i) * GB, comm: "x" }] })), {});
});
test("memory: swap growing > 4 GB within 30 min alerts", () => {
	const run = mem();
	assert.deepEqual(run(ok(0, { swapUsed: 5 * GB })), {});
	assert.deepEqual(run(ok(1, { swapUsed: 7 * GB })), {});
	assert.match(run(ok(3, { swapUsed: 10 * GB })).fail, /swap grew \+5\.0 GB/);
	const slow = mem(); // the same growth over hours does not
	for (let i = 0; i < 10; i++) assert.deepEqual(slow(ok(i * 2, { swapUsed: (5 + i) * GB })), {});
});
test("ps output is parsed", () => assert.deepEqual(R.parsePs("  1  2048 /sbin/launchd\n 42 10 git grep\n"), [{ pid: 1, rss: 2048 * 1024, comm: "launchd" }, { pid: 42, rss: 10240, comm: "git grep" }]));
test("swapusage text is parsed", () => assert.deepEqual(R.parseSwap("vm.swapusage: total = 2048.00M  used = 1024.50M  free = 1023.50M  (encrypted)"), { used: 1024.5 * 1024 ** 2, total: 2 * GB }));
test("disk: alerts below the minimum with free GB and hints; closes only above minimum + margin", async () => {
	let alerting = false, free = R.DISK_MIN_FREE_BYTES - GB;
	const run = async () => { const r = await R.checkDisk({ freeBytes: () => free, hints: () => ["~/.phi/releases 9.0 GB"], swapBytes: () => 8 * GB, alerting: () => alerting, save: a => { alerting = a; } }); return r; };
	assert.match((await run()).fail, /14\.0 GB free.*~\/\.phi\/releases 9\.0 GB.*swap files take 8\.0 GB/);
	free = R.DISK_MIN_FREE_BYTES + R.DISK_MARGIN_BYTES / 2;
	assert.ok((await run()).fail); // inside the margin: still open
	free = R.DISK_MIN_FREE_BYTES + R.DISK_MARGIN_BYTES;
	assert.deepEqual(await run(), {});
	free = R.DISK_MIN_FREE_BYTES + R.DISK_MARGIN_BYTES / 2;
	assert.deepEqual(await run(), {}); // closed: inside the margin does not reopen
});
test("the runner lists memory and disk", () => assert.ok(["memory", "disk"].every(id => CHECKS.some(c => c.id === id))));
