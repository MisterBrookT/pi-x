// @area 4u @speed fast
import test from "node:test";
import assert from "node:assert/strict";
import { pageBack, gapLine, newSince, PAGE_CAP } from "../plugins/foryou/proactive.ts";

// A chat with `total` messages, ids m0..m{total-1}, one minute apart; fetchN returns the newest n, oldest first.
const chat = total => Array.from({ length: total }, (_, i) => ({ id: `m${i}`, time: `2026-11-02 ${String(Math.floor(i / 60)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}`, sender: "x", text: "" }));
const source = all => { const asked = []; return { asked, fetchN: async n => { asked.push(n); return all.slice(-n); } }; };

test("cursor in the newest 30: no extra reads", async () => {
  const all = chat(100), s = source(all);
  const r = await pageBack(all.slice(-30), "m80", all[80].time, s.fetchN);
  assert.equal(r.msgs.length, 30); assert.deepEqual(s.asked, []); assert.equal(r.gap, undefined);
});

test("120 new since the cursor: pages back until the cursor is in view, all 120 are judged", async () => {
  const all = chat(200), s = source(all);
  const r = await pageBack(all.slice(-30), "m79", all[79].time, s.fetchN);
  assert.deepEqual(s.asked, [100, PAGE_CAP]);
  assert.equal(newSince(r.msgs, "m79", all[79].time).length, 120);
  assert.equal(r.gap, undefined);
});

test("deeper than the cap: keeps 300 and reports the gap with count and time range", async () => {
  const all = chat(500), s = source(all);
  const r = await pageBack(all.slice(-30), "m10", all[10].time, s.fetchN);
  assert.equal(r.msgs.length, PAGE_CAP);
  assert.deepEqual(r.gap, { count: 300, more: true, from: all[10].time, to: all[200].time });
  assert.match(gapLine("mango-dev", r.gap, "lark-cli ..."), /^Gap warning: mango-dev had more than 300 new messages since 2026-11-02 00:10; the ones from 2026-11-02 00:10 to 2026-11-02 03:20 were not judged/);
});

test("a short chat history (fewer than asked) is the whole chat: no gap", async () => {
  const all = chat(50).slice(20), s = source(all);
  const r = await pageBack(all.slice(-30), "gone", "2026-11-01 00:00", s.fetchN);
  assert.equal(r.msgs.length, 30); assert.equal(r.gap, undefined);
});

test("sources without paging keep their one window", async () => {
  const all = chat(100);
  assert.equal((await pageBack(all.slice(-30), "m1", all[1].time, undefined)).msgs.length, 30);
});
