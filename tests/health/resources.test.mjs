// @area health @speed commit
// 4u decision: add `memory` (pressure warn/critical or high swap, sustained over 3 samples, no flapping) and `disk` (below 15 GB free, hysteresis +2 GB) health checks with injected readers.
import test from "node:test";
import assert from "node:assert/strict";
const R = await import("../../plugins/health/resources.ts");
const { CHECKS } = await import("../../plugins/health/runner.ts");
const GB = 1024 ** 3;
const ok = { pressure: 1, swapUsed: 0, swapTotal: 4 * GB };
const mem = (...samples) => { let st, i = 0; return () => R.checkMemory({ read: () => samples[i++], state: () => st, save: s => { st = s; } }); };

test("memory: a blip does not alert; sustained bad does; 3 good samples close it", () => {
	const run = mem(...Array(R.MEMORY_SAMPLES - 1).fill({ ...ok, pressure: 2 }), ok, ...Array(R.MEMORY_SAMPLES).fill({ ...ok, pressure: 2 }), ok, ok, ok);
	for (let i = 0; i < R.MEMORY_SAMPLES - 1; i++) assert.deepEqual(run(), {});
	assert.deepEqual(run(), {}); // good sample resets the streak
	for (let i = 0; i < R.MEMORY_SAMPLES - 1; i++) assert.deepEqual(run(), {});
	assert.match(run().fail, /memory pressure warn/);
	for (let i = 0; i < R.MEMORY_SAMPLES - 1; i++) assert.ok(run().fail); // still open while recovering
	assert.deepEqual(run(), {});
});
test("memory: critical pressure and high swap are named", () => {
	assert.match(R.memoryProblem({ ...ok, pressure: R.PRESSURE_CRITICAL }), /critical/);
	assert.match(R.memoryProblem({ ...ok, swapUsed: R.SWAP_USED_MAX_BYTES + 1, swapTotal: 100 * GB }), /swap/);
	assert.match(R.memoryProblem({ ...ok, swapUsed: 3 * GB, swapTotal: 4 * GB }), /swap/);
	assert.equal(R.memoryProblem(ok), "");
});
test("swapusage text is parsed", () => assert.deepEqual(R.parseSwap("vm.swapusage: total = 2048.00M  used = 1024.50M  free = 1023.50M  (encrypted)"), { used: 1024.5 * 1024 ** 2, total: 2 * GB }));
test("disk: alerts below the minimum with free GB and hints; closes only above minimum + margin", () => {
	let alerting = false, free = R.DISK_MIN_FREE_BYTES - GB;
	const run = () => { const r = R.checkDisk({ freeBytes: () => free, hints: () => ["~/.phi/releases 9.0 GB"], alerting: () => alerting, save: a => { alerting = a; } }); return r; };
	assert.match(run().fail, /14\.0 GB free.*~\/\.phi\/releases 9\.0 GB/);
	free = R.DISK_MIN_FREE_BYTES + R.DISK_MARGIN_BYTES / 2;
	assert.ok(run().fail); // inside the margin: still open
	free = R.DISK_MIN_FREE_BYTES + R.DISK_MARGIN_BYTES;
	assert.deepEqual(run(), {});
	free = R.DISK_MIN_FREE_BYTES + R.DISK_MARGIN_BYTES / 2;
	assert.deepEqual(run(), {}); // closed: inside the margin does not reopen
});
test("the runner lists memory and disk", () => assert.ok(["memory", "disk"].every(id => CHECKS.some(c => c.id === id))));
