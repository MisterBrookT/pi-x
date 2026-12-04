// @area health @speed commit
// brook 12-05 ("Mac slow, typing lags"): a load watchdog in the health plugin. When the 5-min load stays above
// cores x 1.0 for 10 min, one 4u item names the top 3 processes and the pi session that started them (parent pid chain);
// it stays quiet under the threshold and fires once per episode. Once a day: a Simulator idle > 6 h with no sim dev
// server, and a launchd job in a restart loop.
import test from "node:test";
import assert from "node:assert/strict";
import { createJiti } from "jiti";
const W = await createJiti(import.meta.url).import("../../plugins/health/load-watch.ts");
const procs = [
	{ pid: 100, ppid: 1, cpu: 3, etime: "01:00:00", command: "/opt/homebrew/bin/node /x/pi-coding-agent/dist/cli.js" },
	{ pid: 200, ppid: 100, cpu: 0, etime: "20:00", command: "/bin/bash -c pytest -n 2" },
	{ pid: 300, ppid: 200, cpu: 570, etime: "19:00", command: "java tlc2.TLC Spec.tla" },
	{ pid: 400, ppid: 1, cpu: 90, etime: "05:00", command: "cc1 build" },
	{ pid: 500, ppid: 1, cpu: 40, etime: "05:00", command: "WindowServer" },
	{ pid: 600, ppid: 1, cpu: 1, etime: "05:00", command: "idle" },
];
const probe = (now, load5, extra = {}) => ({ now, load5, cores: 10, procs: () => procs, cwdOf: p => p === 300 ? "/tmp/k-det" : undefined, sessionName: p => p === 100 ? "kestrel-det" : undefined, ...extra });
const run = (loads, s = { dailyAt: 0 + 1 }) => { const items = []; loads.forEach((l, i) => { const r = W.tick(s, probe(1 + i * 60_000, l)); s = r.state; items.push(...r.items.filter(x => x.sourceKey === "health-load")); }); return items; };

test("sustained load over cores x 1.0 fires once, naming the top process and its pi session", () => {
	assert.equal(W.loadThreshold(10), 10);
	const items = run(Array(20).fill(14));
	assert.equal(items.length, 1, "one item for the whole episode");
	assert.match(items[0].text, /java tlc2\.TLC.*570% CPU.*\/tmp\/k-det.*session kestrel-det/);
	assert.match(items[0].text, /cc1 build/); assert.match(items[0].text, /WindowServer/); assert.doesNotMatch(items[0].text, /idle/);
});

test("under the threshold, or over for less than 10 min, stays quiet; a dip re-arms", () => {
	assert.equal(run(Array(30).fill(9.5)).length, 0);
	assert.equal(run([...Array(9).fill(14), 5, ...Array(9).fill(14)]).length, 0);
	assert.equal(run([...Array(12).fill(14), 5, ...Array(12).fill(14)]).length, 2, "two episodes, two items");
});

test("once a day: idle Simulator without a sim dev server, and a launchd restart loop", () => {
	const sim = { pid: 9, ppid: 1, cpu: 0, etime: "07:00:00", command: "/Applications/Xcode.app/Contents/Developer/Applications/Simulator.app/Contents/MacOS/Simulator" };
	let runs = 10; const extra = { procs: () => [...procs, sim], agents: () => [{ label: "dev.x.loop", runs, exit: 1 }, { label: "dev.x.ok", runs: 5, exit: 0 }] };
	let r = W.tick({}, probe(1, 1, extra));
	assert.deepEqual(r.items.map(i => i.sourceKey), ["health-sim"], "first day: no run baseline yet");
	runs = 50; const r2 = W.tick(r.state, probe(2, 1, extra));
	assert.equal(r2.items.length, 0, "not again within a day");
	const r3 = W.tick(r2.state, probe(1 + W.DAY_MS, 1, extra));
	assert.deepEqual(r3.items.map(i => i.sourceKey).sort(), ["health-launchd-dev.x.loop", "health-sim"]);
	const withDev = { ...extra, procs: () => [...procs, sim, { pid: 8, ppid: 1, cpu: 0, etime: "1:00", command: "node scripts/sim-dev.mjs" }] };
	assert.equal(W.tick({}, probe(1, 1, withDev)).items.length, 0, "a running sim dev server means it is in use");
});
