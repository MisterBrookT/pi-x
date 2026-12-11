// @area 4u @speed commit
// brook 12-09: "FDA ask: when the probe finds the app data blocked (not locked), open System Settings on the Full Disk
// Access pane once, add one 4u item with an 'Open Settings' action, and skip WeChat/DingTalk reads until it's granted.
// Once granted, never again." Fakes only: no real dialog or Settings open.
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

// brook 12-11: "no separate app": the 4u launcher app merges into Phi.app (one macOS identity). launchd runs the daemon as
// `/Applications/Phi.app/Contents/MacOS/phi-mac --run ...`; the Full Disk Access grant and the ask name "Phi".
test("plist: the daemon runs under Phi.app --run; the ask names Phi", () => {
  const pl = readFileSync(new URL("../../scripts/dev.brook.phi-proactive.plist", import.meta.url), "utf8");
  const args = [...pl.split("<key>ProgramArguments</key>")[1].split("</array>")[0].matchAll(/<string>([^<]*)<\/string>/g)].map(m => m[1]);
  assert.deepEqual(args.slice(0, 3), ["/Applications/Phi.app/Contents/MacOS/phi-mac", "--run", "/bin/sh"]);
  assert.match(args.at(-1), /exec \/opt\/homebrew\/bin\/node __HOME__\/\.phi\/live\/personal\/plugins\/foryou\/daemon\.ts$/);
  const items = []; askFda(true, { asked: () => false, markAsked: () => {}, open: () => {}, addItem: t => items.push(t) });
  assert.match(items[0], /turn on "Phi"/);
});

test("no tracked file names the old 'Phi Proactive' app or its launcher", async () => {
  const { execFileSync } = await import("node:child_process");
  const root = new URL("../..", import.meta.url).pathname, self = "tests/foryou/flow-fda-ask.test.mjs";
  // History is never edited (CHANGELOG.md, docs/decisions.md).
  const files = execFileSync("git", ["ls-files"], { cwd: root, encoding: "utf8" }).split("\n").filter(f => f && f !== self && !/(^|\/)(CHANGELOG|decisions)\.md$/.test(f));
  // A test header quoting brook ("// brook <date>: ...") keeps his words.
  const hits = files.filter(f => { try { return readFileSync(root + f, "utf8").split("\n").some(l => /Phi Proactive|phi-proactive-app/.test(l) && !/^\s*\/\/ brook \d/.test(l)); } catch { return false; } });
  assert.deepEqual(hits, []);
});

test("daemon: SIGTERM (a release restart) exits 0, not 1, and a good list read clears the source", () => {
  const src = readFileSync(new URL("../../plugins/foryou/daemon.ts", import.meta.url), "utf8");
  assert.match(src, /process\.on\(sig[^\n]{0,90}process\.exit\(0\)/);
  assert.match(src, /onSuccess: src => \{[^}]*sourceOk\(sourceKey\(src\)/);
});
