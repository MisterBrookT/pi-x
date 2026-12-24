// @area models @speed pr
// @passes-on-base repo split 3b (2026-12-10): personal-plugin cases moved to phi-personal; the base cases are unchanged
import assert from "node:assert/strict";
import "../account/phi-host.mjs";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, existsSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { createJiti } from "jiti";
import { join } from "node:path";
import { registerCacheWatch, readCacheLine, cacheEvents, cacheDaily, appendEvent } from "../../plugins/shared/cache-watch.ts";
import { kvSet, closePhiDb } from "../../plugins/shared/phidb.ts";

function fakePi() {
	const h = {};
	return { h, on: (n, f) => (h[n] ??= []).push(f), getSessionName: () => "4u", fire: (n, e, ctx) => (h[n] ?? []).map(f => f(e, ctx)) };
}
const ctx = { sessionManager: { getSessionId: () => "s1" } };
const promptWith = (clock) => `You are Phi.\n## Tools\nuse them\n## Open loops\n${clock}\n## Rules\nbe brief`;
function turn(pi, system, tools = [{ name: "bash" }]) {
	const payload = { system, tools, messages: [] }, before = JSON.stringify(payload);
	const r = pi.fire("before_provider_request", { payload }, ctx);
	assert.ok(r.every(x => x === undefined), "the watch never returns a replacement payload");
	assert.equal(JSON.stringify(payload), before, "the watch never alters the request");
	pi.fire("turn_end", { message: { role: "assistant", usage: { cacheRead: 1000, cacheWrite: 900 } } }, ctx);
}
// brook 11-20: events and daily sums live in phi.db (log "cache-event", kv "cache-daily") under the given Phi home.
const setup = () => { const dir = mkdtempSync(join(tmpdir(), "cw-")); const pi = fakePi(); registerCacheWatch(pi, { home: dir }); return { dir, pi, events: () => cacheEvents(dir) }; };

// brook 11-09: "add this as a guard, to detect if our system prompt changes often; important for cache".
test("brook 11-09: a prompt with a dynamic section trips the watch, naming that heading and the turn's cache tokens", () => {
	const { pi, events } = setup();
	pi.fire("session_start", { reason: "startup" }, ctx);
	for (let i = 0; i < 4; i++) turn(pi, promptWith(`now ${i}`));
	const e = events();
	assert.equal(e.length, 3, "first call does not count; the next three do");
	assert.deepEqual(e[0].sections, ["Open loops"]);
	assert.equal(e[0].type, "prompt-changed"); assert.equal(e[0].name, "4u"); assert.equal(e[0].session, "s1");
	assert.equal(e[0].cacheWrite, 900); assert.equal(e[0].cacheRead, 1000);
	turn(pi, promptWith("now 3"), [{ name: "bash" }, { name: "read" }]);
	assert.deepEqual(events().at(-1).sections, ["tools"], "a tool-list change is named 'tools'");
});

test("brook 11-09: the stable prompt does not trip the watch, and daily cache sums are recorded", () => {
	const { dir, pi, events } = setup();
	pi.fire("session_start", { reason: "startup" }, ctx);
	for (let i = 0; i < 4; i++) turn(pi, promptWith("fixed"));
	assert.equal(events().length, 0);
	const d = Object.values(cacheDaily(dir))[0].s1;
	assert.deepEqual(d, { name: "4u", cacheRead: 4000, cacheWrite: 3600 });
});

test("brook 11-09: the first call after session_start, /reload, or compaction does not count", () => {
	const { pi, events } = setup();
	pi.fire("session_start", { reason: "startup" }, ctx); turn(pi, promptWith("a"));
	pi.fire("session_compact", {}, ctx); turn(pi, promptWith("b"));
	pi.fire("session_start", { reason: "reload" }, ctx); turn(pi, promptWith("c"));
	assert.equal(events().length, 0);
});

const script = new URL("../../scripts/cache-watch.mjs", import.meta.url).pathname;
const run = (home, day) => spawnSync(process.execPath, [script, day], { env: { ...process.env, PHI_HOME: home }, encoding: "utf8" });
const seed = (home, events, daily) => { for (const e of events) appendEvent(e, home); kvSet("cache-daily", daily, home); closePhiDb(); };
const ev = (h) => ({ type: "prompt-changed", time: new Date(2025, 10, 9, h).toISOString(), session: "s1", name: "4u", sections: ["Open loops"], cacheRead: 10, cacheWrite: 5 });

test("brook 11-09: two changes and modest cache writes pass with exit 0 and clear the line; heavy writes fail", () => {
	const home = mkdtempSync(join(tmpdir(), "cwh-"));
	writeFileSync(join(home, "cache-watch.txt"), "cache: old\n");
	seed(home, [ev(9), ev(10)], { "2025-11-09": { s1: { name: "4u", cacheRead: 10000, cacheWrite: 2000 } } });
	const ok = run(home, "2025-11-09");
	assert.equal(ok.status, 0); assert.equal(existsSync(join(home, "cache-watch.txt")), false);
	seed(home, [], { "2025-11-09": { s1: { name: "4u", cacheRead: 10000, cacheWrite: 2500 } } });
	const bad = run(home, "2025-11-09");
	assert.equal(bad.status, 1); assert.equal(bad.stdout.trim(), "cache: 4u cache writes 25% of reads");
});

// brook 11-09 ("check if cache is still bad"; 4u found phi reading only 12,468 cached tokens per call while a background job
// ran): reads stuck at the system-prompt size for 3+ calls while writes stay big trip an alert at once (event + footer line).
test("brook 11-09: 3 calls reading only the system prompt while writing the conversation raise a prefix-miss alert and the footer line", () => {
	const dir = mkdtempSync(join(tmpdir(), "cw-")), pi = fakePi(), line = join(dir, "line.txt");
	registerCacheWatch(pi, { home: dir, line });
	pi.fire("session_start", { reason: "startup" }, ctx);
	const call = (read, write) => pi.fire("turn_end", { message: { role: "assistant", usage: { cacheRead: read, cacheWrite: write } } }, ctx);
	const evs = () => cacheEvents(dir);
	call(12468, 900); call(80000, 1200); call(120000, 900); // healthy: reads grow
	assert.equal(evs().length, 0);
	call(12468, 150000); call(12468, 160000);
	assert.equal(evs().length, 0, "two misses are not yet an alert");
	call(12468, 170000);
	assert.equal(evs().at(-1).type, "prefix-miss"); assert.equal(evs().at(-1).name, "4u");
	assert.match(readFileSync(line, "utf8"), /cache: 4u reads only the system prompt \(3 calls/);
	call(12468, 170000);
	assert.equal(evs().length, 1, "one alert per run of misses");
});
