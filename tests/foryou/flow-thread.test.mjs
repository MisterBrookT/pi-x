// @area 4u @speed commit
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { forYouView } from "../../plugins/foryou/proactive-store.ts";
import { fySeed } from "../helpers/fy-db.mjs";

const base = { id: "t1", at: "2026-10-19T08:00:00Z", source: "WeChat: 千羽", sourceKey: "wechat:x", title: "Dinner", why: "She waits for your OK", action: "Reply", refs: [], howToRead: "lark-cli read", status: "pending" };

// brook 12-05 (B v2): items are plain text rows; the card fields (why, notes, drafts) are gone, so the page gets no thread at all.
test("forYouView: a db item has no card thread any more (no why, notes or draft)", async t => {
  const dir = await mkdtemp(join(tmpdir(), "phi-thread-")); t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }));
  fySeed(dir, JSON.stringify({ ...base, note: "- 2026-10-20: looked it up" }) + "\n");
  const v = forYouView(dir);
  assert.equal("thread" in v.pending[0] || "latest" in v.pending[0], false);
  assert.equal(v.pending[0].title, base.title);
});
