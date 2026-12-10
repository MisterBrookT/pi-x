// @area 4u @speed commit
import test from "node:test";
import assert from "node:assert/strict";
import { quietSummary } from "../../plugins/core/loop-message.ts";
import "../../plugins/foryou/message-kind.ts"; // 4u registers its message kind (brook 12-10 repo split)
import { remoteMessages } from "../../plugins/remote/session/remote-state.ts";
import { coordinatorContext } from "../../plugins/foryou/proactive-store.ts";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// brook 11-18: batches no longer go to 4u, but old 4u history still holds them; they keep folding to one line.
const batch = "[4u: new messages, 2026-10-17 07:00] ▸ marks what the filter thinks matters.\n\n### 新闻群 (source key k)\nFilter: asks brook\nNew:\n▸ [m1] t Oak: chart?\nRead more: lark";
const chat = '[chat reply from session "mango", thread ab12]\n\nDone, chart updated.\n\nReply with chat send…';

test("quiet: automatic inputs to 4u fold to one line; brook's own words never do", () => {
  assert.equal(quietSummary(batch), "New messages, 新闻群, 1 marked");
  assert.equal(quietSummary(chat), "Reply from mango");
  assert.equal(quietSummary("[chat] what do you think about this?"), undefined);
  assert.equal(quietSummary("New messages from Oak, check them"), undefined);
});

test("quiet: the phone shows automatic inputs as one card (brook 11-05: 4u batch tinted card, session note as a chat card), and hides a bare No change. reply", () => {
  const out = remoteMessages([
    { role: "user", content: batch, timestamp: 1 },
    { role: "assistant", content: [{ type: "text", text: "No change." }], timestamp: 2 },
    { role: "custom", customType: "phi-chat", display: true, content: chat, timestamp: 3 },
    { role: "assistant", content: [{ type: "text", text: "1 new: Oak wants the chart (card)." }], timestamp: 4 },
    { role: "user", content: "what's next?", timestamp: 5 },
  ]);
  assert.deepEqual(out.map(m => m.role), ["system", "system", "assistant", "user"]);
  assert.match(out[0].html, /^<div class="msgcard mc-foryou"><div class="mc-head"><b>4u<\/b><small>New messages, 新闻群, 1 marked<\/small>/);
  assert.doesNotMatch(out[0].html, /\[4u:/, "no raw header");
  assert.match(out[1].html, /<summary>Reply from mango<\/summary>/, "a chat note without details keeps the quiet form; the phone draws it as a chat card (remote-card-family)");
  assert.equal(out[2].text, "1 new: Oak wants the chart (card).");
  assert.equal(out[3].text, "what's next?");
});

test("held batches and urgent lines fold into one quiet line too (phone showed the raw batch)", async () => {
  const held = "[4u: held while you were in a thread with brook — 1 batch since 2026-10-19 11:49]\nSame rules.\n\n[4u: new messages, 2026-10-19 11:49] ▸ marks.\n\n### WeChat: 萧然老师 (source key wechat:x)\nFilter: …";
  assert.equal(quietSummary(held), "Held while you talked, 1 batch, WeChat: 萧然老师");
  assert.equal(quietSummary("[4u: urgent, WeChat 许晴] needs receipt today (full batch held for later)"), "Urgent, WeChat 许晴");
});

// brook 2026-12-10 (repo split, PR 2): "loop-message and inject (the `[4u:` messages: foryou registers a message kind)".
test("the [4u: kind is foryou's registration: base loop-message, inject and remote name no 4u", async () => {
  const { readFileSync } = await import("node:fs");
  for (const f of ["core/loop-message.ts", "core/inject.ts", "remote/index.ts", "remote/session/remote-state.ts"])
    assert.doesNotMatch(readFileSync(new URL(`../../plugins/${f}`, import.meta.url), "utf8"), /\[4u:|"4u"|FORYOU_INPUT/, f);
  const { messageKindOf } = await import("../../plugins/core/message-kinds.ts");
  assert.equal(messageKindOf(batch)?.label, "4u");
  assert.equal(messageKindOf("[4u: brook tapped Parker]")?.customType, "phi-foryou-input");
  assert.equal(messageKindOf("what's next?"), undefined);
});
