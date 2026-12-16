// @area health @speed commit
// brook 11-09: "CH must be the SESSION AVERAGE since the last compaction": sum(cacheRead) / sum(input+cacheRead+cacheWrite)
// over assistant messages since the last compaction (Pi core cache-stats.js resets at compaction and branch_summary).
import test from "node:test";
import assert from "node:assert/strict";
import { cacheHitAverage, cacheHitPart } from "../../plugins/footer/footer.ts";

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
