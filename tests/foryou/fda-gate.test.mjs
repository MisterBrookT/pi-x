// @area 4u @speed commit
// brook 2026-12-11: "Root-cause fix for repeated macOS popups: 'Phi Proactive would like to access data from other
// apps'. Never touch another app's container without FDA (probe TCC.db silently first)."
import test from "node:test";
import assert from "node:assert/strict";
import { hasFullDiskAccess, probeApp } from "../../plugins/foryou/access.ts";
import { dingSyncedAt } from "../../plugins/foryou/proactive-sources.ts";

test("FDA probe: opens only TCC.db; no container path is opened when it fails", async () => {
  const opened = [];
  assert.equal(hasFullDiskAccess(p => { opened.push(p); throw Object.assign(new Error("EPERM"), { code: "EPERM" }); }, () => {}), false);
  assert.equal(opened.length, 1);
  assert.match(opened[0], /com\.apple\.TCC\/TCC\.db$/);
  assert.equal(hasFullDiskAccess(() => 3, () => {}), true);
  const touched = [];
  const fsMock = { readdir: p => (touched.push(p), []), stat: p => (touched.push(p), { mtimeMs: 1 }) };
  assert.equal(dingSyncedAt(undefined, { fda: () => false, ...fsMock }), 0);
  assert.equal(await probeApp("wechat", { fda: async () => false, list: async d => (touched.push(d), "ok") }), "no-fda");
  assert.equal(await probeApp("dingtalk", { fda: async () => false, list: async d => (touched.push(d), "ok") }), "no-fda");
  assert.deepEqual(touched, [], "no container path touched without FDA");
  dingSyncedAt("/x/Containers/ding", { fda: () => true, ...fsMock });
  assert.deepEqual(touched, ["/x/Containers/ding"], "with FDA the read goes ahead");
});
