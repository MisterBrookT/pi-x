// @area agents @speed commit
// brook 12-20 (stability-3 item 3): "'Anthropic rejected fast mode ... using normal speed' on every model switch. Say it once
// per session per model (state that survives /reload), and don't notify at all for a switch the user didn't make (Auto
// route, role re-pick)."
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
process.env.PHI_HOME = mkdtempSync(join(tmpdir(), "fastwarn-"));
const { default: fastMode } = await import("../../plugins/fast-mode/index.ts");
const { setFastModeEnabled, recordFastModeFallback, fastModeActiveFor } = await import("../../plugins/shared/fast-mode.ts");
const { host } = await import("../../plugins/fast-mode/host.ts");
const { withRoleApply } = await import("../../plugins/shared/role-models.ts");

const OPUS = { provider: "anthropic", api: "anthropic-messages", id: "claude-opus-5-5" };
const FABLE = { provider: "anthropic", api: "anthropic-messages", id: "claude-fable-5-2" };

function load(entries) {
  const h = new Map(), notes = [];
  const pi = { on: (n, f) => h.set(n, f), appendEntry: (customType, data) => entries.push({ type: "custom", customType, data }), registerCommand() {}, events: { on() {}, emit(_event, bag) { Object.assign(bag, host()); } } };
  fastMode(pi);
  const ctx = { hasUI: true, ui: { notify: (m) => notes.push(m) }, sessionManager: { getEntries: () => entries } };
  return { notes, select: (model, source = "set") => h.get("model_select")({ model, source }, ctx) };
}

test("fast-mode warning: once per model per session, kept over /reload, never for role apply or restore", async () => {
  setFastModeEnabled(true); recordFastModeFallback(OPUS); recordFastModeFallback(FABLE);
  assert.equal(fastModeActiveFor(OPUS), false, "a refused model is not asked for fast mode again");
  const entries = [];
  let s = load(entries);
  s.select(OPUS); s.select(FABLE); s.select(OPUS); s.select(FABLE);
  assert.equal(s.notes.length, 2);
  s = load(entries); // /reload: same session entries, fresh plugin
  s.select(OPUS);
  assert.equal(s.notes.length, 0);
  const other = load([]);
  await withRoleApply(async () => other.select(OPUS));
  other.select(FABLE, "restore");
  assert.equal(other.notes.length, 0);
});
