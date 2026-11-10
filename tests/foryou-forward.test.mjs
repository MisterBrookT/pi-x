// @area 4u @speed fast
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { filterPrompt, parseFilter, forwardPrompt, reviewPrompt } from "../plugins/foryou/forward.ts";
import * as __m4 from "../plugins/foryou/proactive-store.ts";
const { trackTurn, activityFile, createItem, waitingCards, coordinatorContext } = __m4;
import { parseInbox } from "../plugins/foryou/proactive.ts";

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

test("forward: one message to 4u with every passed batch, marked messages, and what to do", () => {
  const t = forwardPrompt([{ source: src, sourceKey: "feishu:c1", fresh: [msg("m1", "Oak", "曲线啥时候出"), msg("m2", "x", "哈哈")], context: [], why: "Oak asks him", ids: ["m1"], howToRead: "lark-cli …" }], new Date("2026-10-18T02:00:00Z"));
  assert.match(t, /^\[4u: new messages, 2026-10-18 02:00\]/);
  assert.match(t, /### 新闻群 \(source key feishu:c1\), project ~\/w\/news/);
  assert.match(t, /▸ \[m1\].*Oak: 曲线啥时候出/);
  assert.match(t, /  \[m2\]/);
  assert.match(t, /loops tool "create"/);
  assert.match(t, /ONE short message/);
});




test("review: hourly prompt lists every open card and asks 4u to check what changed, without acting outward", () => {
  const p = reviewPrompt({ open: [{ id: "a1", title: "Reply Oak", status: "pending", at: "x", due: "2026-10-18" }, { id: "b2", title: "Backtest", status: "onit", at: "x", session: "mango" }], since: "2026-10-17T06:00:00Z", now: new Date("2026-10-17T07:00:00Z") });
  assert.match(p, /^\[4u: hourly review, 2026-10-17 07:00; last review 2026-10-17 06:00\]/);
  assert.match(p, /id=a1 \[pending, due 2026-10-18\] Reply Oak/);
  assert.match(p, /id=b2 \[onit, mango\] Backtest/);
  assert.match(p, /brook may have done it himself[\s\S]*close it/);
  assert.match(p, /Do not start work and do not send anything/);
});

test("regression: brook's own reply in a chat with an open item reaches 4u as his, under any of his names", async () => {
  const { mineClosing } = await import("../plugins/foryou/forward.ts");
  const { isMe, planBatch } = await import("../plugins/foryou/proactive.ts");
  // His real sender names seen in the logs; config me is "王小明".
  for (const n of ["brookzz", "王小明 某大学 brook", "王小明", "小 brook"]) assert.ok(isMe(n, "王小明"), n);
  for (const n of ["孙丽61", "Oak", "brooklyn", ""]) assert.ok(!isMe(n, "王小明"), n);
  const fresh = [msg("9", "brookzz", "机票买好了")];
  assert.deepEqual(mineClosing(fresh, "王小明", 1).map(m => m.id), ["9"], "skips the cheap filter");
  assert.deepEqual(mineClosing(fresh, "王小明", 0), [], "no open item here: nothing to close");
  assert.equal(planBatch(fresh, "8", "王小明", 0).judge, false, "his own chatter alone is free");
  const text = forwardPrompt([{ source: src, sourceKey: "k", fresh, context: [], why: "", ids: ["9"], howToRead: "" }], new Date(), "王小明");
  assert.match(text, /brookzz \(me = brook\): 机票买好了/);
  assert.match(text, /from brook himself .* close it/);
});

test("categories: every line has one of five fixed kinds; 4u sets it, old lines get a sensible guess", async () => {
  const { KINDS, guessKind, parseLineEdits, applyLineEdits, linesForPrompt } = await import("../plugins/foryou/proactive-lines.ts");
  assert.deepEqual([...KINDS], ["research", "launch", "phd", "personal", "admin"]);
  assert.equal(guessKind({ id: "kestrel-launch", name: "Kestrel launch" }), "launch");
  assert.equal(guessKind({ id: "benchmark", name: "Benchmark / eval" }), "research");
  assert.equal(guessKind({ id: "phd", name: "PhD / school" }), "phd");
  assert.equal(guessKind({ id: "accountkit", name: "accountkit" }), "admin");
  const e = parseLineEdits([{ id: "x", name: "X", state: "s", kind: "launch" }, { id: "y", name: "Y", state: "s", kind: "random" }]);
  assert.equal(e[0].kind, "launch"); assert.equal(e[1].kind, undefined, "unknown kinds are refused");
  const { lines } = applyLineEdits([], e);
  assert.match(linesForPrompt(lines), /line=x "X" kind=launch/);
});

