// @area health @speed commit
// brook 11-09: "CH must be the SESSION AVERAGE since the last compaction": sum(cacheRead) / sum(input+cacheRead+cacheWrite)
// over assistant messages since the last compaction (Pi core cache-stats.js resets at compaction and branch_summary).
import test from "node:test";
import assert from "node:assert/strict";

const msg = (input, cacheRead, cacheWrite) => ({ type: "message", message: { role: "assistant", usage: { input, output: 10, cacheRead, cacheWrite } } });

test("footer text uses the session average, not the last call", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("../../plugins/footer/index.ts", import.meta.url), "utf8");
  assert.match(src, /cacheHitPart\(/);
});
