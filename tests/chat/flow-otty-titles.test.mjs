// @area chat @speed pr
// brook 12-20: "Otty sidebar names unreadable ... every Otty row shows the session's board name (desk, tools, kestrel...),
// focused or not, tmux-attach rows too." Otty labels a row by the OSC 0/2 title (title-from-osc). A Pi in the hub's tmux
// sets its pane title, but tmux (set-titles off) never passed it to the attach client's terminal, so Otty showed the
// attach command. Pi also writes its own "π - name - cwd" title on reload and other redraws, after ours.
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";
process.env.PHI_HOME = mkdtempSync(join(tmpdir(), "chat-otty-home-"));
const jiti = createJiti(import.meta.url);
const { default: registerChat, titleDeps } = await jiti.import("../../plugins/chat/index.ts");

function start(t, env) {
  const root = mkdtempSync(join(tmpdir(), "chat-otty-"));
  process.env.PHI_CHAT_DIR = root;
  const old = { TMUX: process.env.TMUX, TMUX_PANE: process.env.TMUX_PANE };
  Object.assign(process.env, env);
  const calls = []; titleDeps.tmux = (args) => calls.push(args);
  t.after(() => { delete process.env.PHI_CHAT_DIR; for (const [k, v] of Object.entries(old)) v === undefined ? delete process.env[k] : process.env[k] = v; });
  const handlers = {}, titles = [];
  registerChat({ events: { on() {}, emit() {} }, on: (e, f) => { (handlers[e] ??= []).push(f); }, registerTool() {}, registerMessageRenderer() {}, sendMessage() {}, getSessionName: () => "kestrel" });
  const ctx = { cwd: "/w/kestrel", hasUI: true, sessionManager: { getSessionId: () => "K1" }, ui: { setStatus() {}, setTitle: (x) => titles.push(x) } };
  for (const f of handlers.session_start) f({}, ctx);
  t.after(() => { for (const f of handlers.session_shutdown) f({}, ctx); });
  return { handlers, ctx, titles, calls };
}

test("in tmux, the session passes its pane title out to the attach client's terminal (set-titles on, '#{pane_title}')", (t) => {
  const { calls } = start(t, { TMUX: "/private/tmp/tmux-501/phi-hub,1,0", TMUX_PANE: "%30" });
  assert.deepEqual(calls, [["set-option", "-t", "%30", "set-titles", "on", ";", "set-option", "-t", "%30", "set-titles-string", "#{pane_title}"]]);
});

test("outside tmux nothing is run", (t) => {
  const { calls } = start(t, { TMUX: "", TMUX_PANE: "" });
  assert.deepEqual(calls, []);
});

test("the board name is re-applied after each turn, since Pi rewrites its own title (reload, redraws)", (t) => {
  const { handlers, ctx, titles } = start(t, { TMUX: "", TMUX_PANE: "" });
  titles.length = 0;
  for (const f of handlers.agent_end) f({}, ctx);
  assert.deepEqual(titles, ["kestrel"]);
});
