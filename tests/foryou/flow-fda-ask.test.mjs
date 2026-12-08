// @area 4u @speed commit
// brook 12-09: "FDA ask: when the probe finds the app data blocked (not locked), open System Settings on the Full Disk
// Access pane once, add one 4u item with an 'Open Settings' action, and skip WeChat/DingTalk reads until it's granted.
// Once granted, never again." And: "a test that fails if the bundle id or the signing identity in install.sh changes,
// unless docs/decisions.md has an entry for it." Fakes only: no real dialog or Settings open.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { askFda, probeApp, FDA_SETTINGS } from "../../plugins/foryou/access.ts";

test("probe: without Full Disk Access the app folder is not touched (no per-app popup)", async () => {
  const r = await probeApp("wechat", { fda: async () => false, list: async () => assert.fail("must not touch app data") });
  assert.equal(r, "no-fda");
  assert.equal(await probeApp("wechat", { fda: async () => true, list: async () => "ok" }), "ok");
});

test("ask: opens the Full Disk Access pane and adds one item, once ever; never when not blocked", () => {
  let asked = false; const opened = [], items = [];
  const d = { asked: () => asked, markAsked: () => { asked = true; }, open: u => opened.push(u), addItem: t => items.push(t) };
  assert.equal(askFda(false, d), false);
  assert.equal(askFda(true, d), true);
  assert.equal(askFda(true, d), false);
  assert.deepEqual(opened, [FDA_SETTINGS]);
  assert.match(FDA_SETTINGS, /Privacy_AllFiles/);
  assert.equal(items.length, 1);
  assert.match(items[0], /Open Settings/);
});

test("install.sh: bundle id and signing identity change only with a decisions.md entry", () => {
  const sh = readFileSync(new URL("../../scripts/phi-proactive-app/install.sh", import.meta.url), "utf8");
  const dec = readFileSync(new URL("../../docs/decisions.md", import.meta.url), "utf8");
  const id = sh.match(/^id=(\S+)/m)?.[1];
  const ident = sh.match(/^identity=(.*)$/m)?.[1];
  assert.equal(id, "dev.brook.phi-proactive", "bundle id changed: add a docs/decisions.md entry and update this test");
  assert.equal(ident, '${PHI_SIGN_IDENTITY:-$(security find-identity -v -p codesigning | sed -n \'s/.*"\\(.*\\)"/\\1/p\' | head -1)}', "signing identity changed: add a docs/decisions.md entry and update this test");
  assert.match(sh, /<string>dev\.brook\.phi-proactive<\/string>/, "Info.plist id matches");
  assert.match(dec, /## \d{4}-\d{2}-\d{2}: Phi Proactive keeps bundle id dev\.brook\.phi-proactive/);
});

test("daemon: SIGTERM (a release restart) exits 0, not 1, and a good list read clears the source", () => {
  const src = readFileSync(new URL("../../plugins/foryou/daemon.ts", import.meta.url), "utf8");
  assert.match(src, /process\.on\(sig[^\n]{0,90}process\.exit\(0\)/);
  assert.match(src, /onSuccess: src => \{[^}]*sourceOk\(sourceKey\(src\)/);
});
