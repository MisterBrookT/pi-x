// @area 4u @speed commit
// brook 12-03 (4u 03334d2b, "session memory leak"): "4 pi node processes in the 4u session held 7.8 GB ... no killers
// or watchdogs." Measured: Pi keeps every entry of a session file in memory, and 4u's file had grown to 539 MB
// (426 MB of old tool results, all before its last compaction) = 744 MB RSS just to open it. Rule: before 4u
// starts, a file over the cap is cut to what the model still sees (from the last compaction's first kept entry
// on), so 4u's memory is bounded by the cap, not its age.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";
const store = await createJiti(import.meta.url).import("../../plugins/foryou/proactive-store.ts");

function session(turns) {
  const lines = [{ type: "session", version: 3, id: "pix-foryou", cwd: "/h/4u", timestamp: "t" }];
  let parent = null, n = 0;
  const add = e => { const id = `e${n++}`; lines.push({ ...e, id, parentId: parent }); parent = id; return id; };
  let kept;
  for (let t = 0; t < turns; t++) {
    const u = add({ type: "message", message: { role: "user", content: `turn ${t}` } });
    add({ type: "message", message: { role: "toolResult", content: [{ type: "text", text: "x".repeat(20000) }] } });
    if (t === turns - 3) kept = u;
  }
  add({ type: "compaction", summary: "so far", firstKeptEntryId: kept, tokensBefore: 1 });
  add({ type: "message", message: { role: "user", content: "after" } });
  return lines.map(l => JSON.stringify(l)).join("\n") + "\n";
}

test("a 4u session file over the cap is cut to the context after its last compaction; repeated turns stay bounded", () => {
  const dir = mkdtempSync(join(tmpdir(), "4u-trim-")), f = join(dir, "2026-10-10T11-34-34-634Z_pix-foryou.jsonl");
  const sizes = [];
  for (const turns of [100, 400, 1600]) {
    writeFileSync(f, session(turns));
    assert.equal(store.trimForYouSession(f, 1e5), true);
    sizes.push(statSync(f).size);
  }
  assert.ok(Math.max(...sizes) < 1e5, `bounded: ${sizes}`);
  assert.ok(sizes[2] - sizes[0] < 1000, "size does not grow with age");
  const entries = readFileSync(f, "utf8").trim().split("\n").map(l => JSON.parse(l));
  assert.equal(entries[0].type, "session");
  assert.equal(entries[1].parentId, null, "first kept entry is the new root");
  assert.equal(entries[1].message.content, "turn 1597");
  assert.equal(entries.at(-1).message.content, "after");
  const ids = new Set(entries.map(e => e.id));
  for (const e of entries.slice(2)) assert.ok(ids.has(e.parentId), "chain intact");
  assert.deepEqual(readdirSync(dir), ["2026-10-10T11-34-34-634Z_pix-foryou.jsonl"], "no extra files");
});

test("a small file or one without a compaction is left alone", () => {
  const dir = mkdtempSync(join(tmpdir(), "4u-trim-")), f = join(dir, "s.jsonl");
  writeFileSync(f, session(10));
  assert.equal(store.trimForYouSession(f, 1e9), false);
  writeFileSync(f, JSON.stringify({ type: "session", id: "x" }) + "\n" + JSON.stringify({ type: "message", id: "a", parentId: null, message: { role: "user", content: "x".repeat(5000) } }) + "\n");
  assert.equal(store.trimForYouSession(f, 10), false);
});
