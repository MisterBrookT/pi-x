// @area models @speed pr
import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, existsSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { createJiti } from "jiti";
import { join } from "node:path";
import { registerCacheWatch, readCacheLine, cacheEvents, cacheDaily, appendEvent } from "../../plugins/shared/cache-watch.ts";
import { kvSet, closePhiDb } from "../../plugins/core/phidb.ts";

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
const script = new URL("../../scripts/cache-watch.mjs", import.meta.url).pathname;
const run = (home, day) => spawnSync(process.execPath, [script, day], { env: { ...process.env, PHI_HOME: home }, encoding: "utf8" });
const seed = (home, events, daily) => { for (const e of events) appendEvent(e, home); kvSet("cache-daily", daily, home); closePhiDb(); };
const ev = (h) => ({ type: "prompt-changed", time: new Date(2025, 10, 9, h).toISOString(), session: "s1", name: "4u", sections: ["Open loops"], cacheRead: 10, cacheWrite: 5 });
const setup = () => { const dir = mkdtempSync(join(tmpdir(), "cw-")); const pi = fakePi(); registerCacheWatch(pi, { home: dir }); return { dir, pi, events: () => cacheEvents(dir) }; };


test("brook 11-09: the daily script flags >2 mid-session changes with one line, exit 1, and the footer leaves it out", async () => {
	const home = mkdtempSync(join(tmpdir(), "cwh-"));
	seed(home, [ev(9), ev(10), ev(11)], { "2025-11-09": { s1: { name: "4u", cacheRead: 10000, cacheWrite: 100 } } });
	const r = run(home, "2025-11-09");
	assert.equal(r.status, 1);
	assert.equal(r.stdout.trim(), "cache: 4u prompt changed 3x today, Open loops");
	assert.equal(readCacheLine(join(home, "cache-watch.txt")), "cache: 4u prompt changed 3x today, Open loops");
	process.env.PHI_HOME = home;
	const { placed } = await createJiti(import.meta.url).import("../../plugins/footer/status-text.ts");
	const { PLACE } = await import("../../plugins/core/screen-state.ts");
	const slot = PLACE().health;
	// brook 11-09: "too complicated, like wrap up, rest at 20:00, cache: phi... should be simple": the file stays, the footer drops it.
	assert.doesNotMatch(placed(new Map(), slot) ?? "", /cache:/, "the footer health slot leaves the cache line out");
	delete process.env.PHI_HOME;
	const { weekCard } = await import("../../plugins/foryou/filter-review.ts");
	assert.match(weekCard([], [], "cache: 4u prompt changed 3x today").prepared, /cache: 4u prompt changed 3x/, "the weekly review carries it");
});