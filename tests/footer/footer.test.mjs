// @area ui-mac @speed commit
import test from "node:test";
import assert from "node:assert/strict";
import { defaultFooterOptions, formatTokens, tokenSpeed } from "../../plugins/footer/footer.ts";

test("footer defaults favor useful operational metrics over cost", () => {
  assert.equal(defaultFooterOptions.tokenSpeed, true);
  assert.equal(defaultFooterOptions.cacheHit, true);
  assert.equal(defaultFooterOptions.cost, false);
});

test("footer formats usage and computes latest-request rates", () => {
  assert.equal(formatTokens(2100), "2.1k");
  assert.equal(formatTokens(156000), "156k");
  assert.equal(tokenSpeed(120, 1000, 4000), 40);
});

// brook 11-10 (core step 4d): the phone footer reads the store's footer part; behaviour covered in screen-behaviour.test.mjs.
test("the Mac footer shares its exact metrics and model text for the phone (store footer part)", async () => {
  const { setScreenPart, phoneFooter } = await import("../../plugins/core/screen-state.ts");
  setScreenPart("footer", { path: "~", links: [], metrics: "CH 75.0%", right: "opus high" });
  try { assert.deepEqual(phoneFooter(), { metrics: "CH 75.0%", right: "opus high" }); } finally { setScreenPart("footer", undefined); }
});

// brook 11-14 "the filter in iPhone or iPad is not consistent with what is shown in Mac": his phone kept a plan line
// the Mac had already updated. Only the live line was watched for a quick push; every screen row and the footer
// count now, so a plan, 4u or status change reaches the phone at once.
test("the phone push key changes with any screen row or the footer, not only the live line", async () => {
  const { screenKey } = await import("../../plugins/core/live-line.ts");
  const base = { busy: false, screen: [{ kind: "todo", todo: { done: 3, total: 6, now: "v5 whole plan to brook" } }], footer: { right: "opus" } };
  const plan = { ...base, screen: [{ kind: "todo", todo: { done: 1, total: 3, now: "news-infra: first-seen" } }] };
  const strip = { ...base, screen: [...base.screen, { kind: "foryou", foryou: { count: 13, folded: false, rows: [] } }] };
  assert.notEqual(screenKey(base), screenKey(plan), "plan line");
  assert.notEqual(screenKey(base), screenKey(strip), "4u strip");
  assert.notEqual(screenKey(base), screenKey({ ...base, footer: { right: "auto" } }), "footer");
  assert.equal(screenKey(base), screenKey(structuredClone(base)), "same screen, same key");
});
