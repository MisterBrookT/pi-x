// @area 4u @speed commit
// @passes-on-base 12-05 B v2: only tests of removed code (card prefill, trackTurn, fetch streak, card fields) were deleted
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { filterPrompt, parseFilter } from "../../plugins/foryou/forward.ts";
import { parseInbox } from "../../plugins/foryou/proactive.ts";

const src = { name: "新闻群", kind: "feishu", chat: "group", project: "~/w/news" };
const msg = (id, sender, text) => ({ id, time: "2026-10-15 19:17", sender, text });

test("filter: asks only pass or drop, and names the @someone-else rule", () => {
  const p = filterPrompt({ me: "王小明", source: src, context: [], fresh: [msg("m1", "高峰64", "@薛凯 训练时是不是这样")], memory: "", lines: "- bench" });
  assert.match(p, /an @mention of another person makes that question theirs/);
  assert.match(p, /\[m1\].*@薛凯/);
  assert.deepEqual(parseFilter('ok {"pass": true, "why": "asks him", "ids": ["m1"]}'), { pass: true, why: "asks him", ids: ["m1"] });
  assert.equal(parseFilter("{\"why\": 1}"), undefined);
  assert.equal(parseFilter("nope"), undefined);
});






test("regression: brook's own reply in a chat with an open item reaches 4u as his, under any of his names", async () => {
  const { mineClosing } = await import("../../plugins/foryou/forward.ts");
  const { isMe, planBatch, setMeAliases } = await import("../../plugins/foryou/proactive.ts");
  setMeAliases(["brookzz", "王小明", "小 brook"]); // config foryou.meAliases
  // His real sender names seen in the logs; config me is "王小明".
  for (const n of ["brookzz", "王小明 某大学 brook", "王小明", "小 brook"]) assert.ok(isMe(n, "王小明"), n);
  for (const n of ["孙丽61", "Oak", "brooklyn", ""]) assert.ok(!isMe(n, "王小明"), n);
  const fresh = [msg("9", "brookzz", "机票买好了")];
  assert.deepEqual(mineClosing(fresh, "王小明", 1).map(m => m.id), ["9"], "skips the cheap filter");
  assert.deepEqual(mineClosing(fresh, "王小明", 0), [], "no open item here: nothing to close");
  assert.equal(planBatch(fresh, "8", "王小明", 0).judge, false, "his own chatter alone is free");
});

