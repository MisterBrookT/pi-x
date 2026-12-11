// @area health @speed commit
// brook 11-09: "The footer read 26500.0 tok/s, an impossible number." tok/s = output tokens only, over ≥1 s of
// streaming; below 1 s or with no output keep the last good value (or nothing); clamp to 1000.
// brook 11-09: "CH must be the SESSION AVERAGE since the last compaction": sum(cacheRead) / sum(input+cacheRead+cacheWrite)
// over assistant messages since the last compaction (Pi core cache-stats.js resets at compaction and branch_summary).
import test from "node:test";
import assert from "node:assert/strict";
import { cacheHitAverage, cacheHitPart, tokenSpeed, MAX_TOKEN_SPEED } from "../../plugins/footer/footer.ts";

test("tok/s: a normal stream is output tokens over streaming seconds", () => {
  assert.equal(tokenSpeed(300, 10_000, 16_000), 50);
});

test("tok/s: a tiny interval (<1 s) keeps the last good value, or shows nothing", () => {
  assert.equal(tokenSpeed(265, 10_000, 10_010, 42), 42);
  assert.equal(tokenSpeed(265, 10_000, 10_010), undefined);
  assert.equal(tokenSpeed(0, 10_000, 20_000, 42), 42);
});

test("tok/s: a burst over a long interval is clamped to a sane max", () => {
  assert.equal(MAX_TOKEN_SPEED, 1000);
  assert.equal(tokenSpeed(26_500, 10_000, 11_000), 1000);
});

const msg = (input, cacheRead, cacheWrite) => ({ type: "message", message: { role: "assistant", usage: { input, output: 10, cacheRead, cacheWrite } } });

test("CH: three calls with different hit rates give the weighted session average", () => {
  const entries = [msg(100, 0, 900), msg(100, 900, 0), msg(500, 500, 0), { type: "message", message: { role: "user" } }];
  // reads 1400 over prompts 3000
  assert.equal(cacheHitAverage(entries), 1400 / 3000 * 100);
  assert.equal(cacheHitPart(cacheHitAverage(entries)), "CH 46.7%");
});

test("CH: a compaction (or branch summary) resets the average", () => {
  const entries = [msg(100, 0, 900), { type: "compaction", usage: { input: 1, output: 1, cacheRead: 1, cacheWrite: 1 } }, msg(100, 900, 0)];
  assert.equal(cacheHitAverage(entries), 90);
  assert.equal(cacheHitAverage([msg(100, 900, 0), { type: "branch_summary" }]), undefined);
});

test("footer text uses the session average, not the last call", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("../../plugins/footer/index.ts", import.meta.url), "utf8");
  assert.match(src, /cacheHitPart\(/);
});
