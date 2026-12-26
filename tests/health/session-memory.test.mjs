// @area health @speed commit
// tools 2026-12-26: "an alert when a session's heap passes about 1.2 GB". Rule: one alert per process, only for memory that stays.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkSessionMemory } from "../../plugins/health/session-memory.ts";
import { applyResults } from "../../plugins/health/runner.ts";
import { deliverAlert } from "../../plugins/chat/alert.ts";
import { recordUsage } from "../../plugins/health/usage-store.ts";

const MIN = 60_000, T = Date.parse("2026-12-26T00:00:00Z");
const rows = (heaps, o = {}) => () => heaps.map((heap, i) => ({ at: T + i * MIN, data: { pid: 7, name: "kairos", cwd: "/", cpu: 1, rss: 1, heap, ...o } }));
const one = (...a) => checkSessionMemory(T, rows(...a))[0];

test("a heap that stays above the limit fails; a peak, a young process and a subagent do not", () => {
	assert.match(one([1300, 1500, 1400, 1450, 1300]).fail, /session kairos .*restart it/);
	assert.equal(one([1300, 1500, 300, 1450, 1300]).fail, undefined, "it was freed in between");
	assert.deepEqual(one([1300, 1300]), { id: "session-memory:kairos", skip: true });
	assert.deepEqual(checkSessionMemory(T, rows([1300, 1300, 1300, 1300, 1300], { child: true })), []);
	const restarted = () => [...rows([1700, 1700, 1700, 1700, 1700])(), ...rows([90, 90, 90, 90, 90], { pid: 8 })()];
	assert.deepEqual(checkSessionMemory(T, restarted), [{ id: "session-memory:kairos" }]);
});

test("the lead gets one alert per process while the numbers move, and one note when it is over", async () => {
	const root = mkdtempSync(join(tmpdir(), "mem-alert-")); mkdirSync(join(root, "lead/inbox"), { recursive: true });
	writeFileSync(join(root, "lead/me.json"), JSON.stringify({ name: "lead", cwd: "/", pid: process.pid, session: "s", at: T, status: "idle" }));
	const owners = () => ({ lead: "lead", repos: {}, checks: {}, skip: [], atOnce: 1, asks: {} });
	const run = (now, heap) => { for (let i = 0; i < 9; i++) recordUsage({ cpu: 1, rss: 1, heap: heap + i }, { name: "kairos", cwd: "/" }, now - i * MIN); return applyResults(checkSessionMemory(now), r => deliverAlert(r, { root, now, launch: async () => {} }), owners); };
	const got = () => readdirSync(join(root, "lead/inbox")).map(f => JSON.parse(readFileSync(join(root, "lead/inbox", f), "utf8")).text);
	for (let h = 0; h < 30; h += 5) await run(T + h * 60 * MIN, 1300 + h);
	assert.equal(got().length, 1); assert.match(got()[0], /session kairos/);
	await run(T + 40 * 60 * MIN, 90); await run(T + 41 * 60 * MIN, 90); assert.equal(got().length, 2); assert.ok(got().some(t => /fixed/.test(t)));
});
