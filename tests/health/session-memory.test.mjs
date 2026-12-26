// @area health @speed commit
// tools 2026-12-26: "an alert when a session's heap passes about 1.2 GB". Rule: one alert per climb, naming session, heap and limit, only for memory that stays.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkSessionMemory } from "../../plugins/health/session-memory.ts";
import { applyResults } from "../../plugins/health/runner.ts";
import { deliverAlert } from "../../plugins/chat/alert.ts";
import { kvSet } from "../../plugins/shared/phidb.ts";
import { recordUsage } from "../../plugins/health/usage-store.ts";

const MIN = 60_000, T = Date.parse("2026-12-26T00:00:00Z");
const rows = (heaps, o = {}) => () => heaps.map((heap, i) => ({ at: T + i * MIN, data: { pid: 7, name: "kairos", cwd: "/", cpu: 1, rss: 1, heap, ...o } }));
const one = (...a) => { kvSet("health-session-memory", {}); return checkSessionMemory(T, rows(...a))[0]; };

test("a heap that stays above the limit fails; a peak, a young process and a subagent do not", () => {
	assert.match(one([1300, 1500, 1400, 1450, 1300]).fail, /session kairos holds 1\.3 GB .*above 1\.2 GB.*restart it/);
	assert.equal(one([1300, 1500, 300, 1450, 1300]).fail, undefined, "it was freed in between");
	assert.deepEqual(one([1300, 1300]), { id: "session-memory:kairos", skip: true });
	assert.deepEqual(checkSessionMemory(T, rows([1300, 1300, 1300, 1300, 1300], { child: true })), []);
	const restarted = () => [...rows([1700, 1700, 1700, 1700, 1700])(), ...rows([90, 90, 90, 90, 90], { pid: 8 })()];
	assert.deepEqual(checkSessionMemory(T, restarted), [{ id: "session-memory:kairos" }]);
});

test("the lead gets one alert per climb while the numbers move, one note when it is over, and a new alert for the next climb", async () => {
	const root = mkdtempSync(join(tmpdir(), "mem-alert-")); mkdirSync(join(root, "lead/inbox"), { recursive: true });
	writeFileSync(join(root, "lead/me.json"), JSON.stringify({ name: "lead", cwd: "/", pid: process.pid, session: "s", at: T, status: "idle" }));
	const owners = () => ({ lead: "lead", repos: {}, checks: {}, skip: [], atOnce: 1, asks: {} });
	const run = (now, heap) => { for (let i = 0; i < 9; i++) recordUsage({ cpu: 1, rss: 1, heap: heap + i }, { name: "kairos", cwd: "/" }, now - i * MIN); return applyResults(checkSessionMemory(now), r => deliverAlert(r, { root, now, launch: async () => {} }), owners); };
	const got = () => readdirSync(join(root, "lead/inbox")).map(f => JSON.parse(readFileSync(join(root, "lead/inbox", f), "utf8")).text);
	const alerts = () => got().filter(t => !/fixed/.test(t)).length, fixed = () => got().filter(t => /fixed/.test(t)).length;
	for (let m = 0; m < 200; m += 10) await run(T + m * MIN, 1300 + m);
	assert.deepEqual([alerts(), fixed()], [1, 0]); assert.match(got()[0], /session kairos holds 1\.3 GB/);
	await run(T + 210 * MIN, 1100); assert.deepEqual([alerts(), fixed()], [1, 0], "a little under the limit is the same climb");
	await run(T + 230 * MIN, 90); await run(T + 250 * MIN, 90); assert.deepEqual([alerts(), fixed()], [1, 1]);
	await run(T + 270 * MIN, 1300); await run(T + 290 * MIN, 1350); assert.deepEqual([alerts(), fixed()], [2, 1]);
});
