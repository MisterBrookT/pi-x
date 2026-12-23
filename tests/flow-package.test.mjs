// @area tools @speed commit
// brook 2026-12-11: "every extra extension like subagents should move to phi-brook": these cases moved from phi's tests/flow-package.test.mjs with the plugins they test.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir, access } from "node:fs/promises";
const root=new URL("../",import.meta.url);
// brook 2026-11-24/25: goal and pin go; todo stays ("todo is absolutely good").
test("Phi exposes only its focused capability set",async()=>{const j=JSON.parse(await readFile(new URL("package.json",root)));const e=j.pi.extensions.join("\n");for(const x of ["./plugins/subagents/index.ts","./plugins/job/index.ts","./plugins/todo/index.ts"]) assert.ok(e.includes(x));for(const gone of ["goal","artifacts"]) assert.ok(!e.includes(`./plugins/${gone}/`),gone);assert.equal(j["pi-subagents"],undefined);assert.equal(j.pi.skills,undefined);});

test("slash commands stay minimal", async () => {
  const capabilities = await readFile(new URL("plugins/core/capabilities.ts", root), "utf8");
  const fast = await readFile(new URL("plugins/fast-mode/index.ts", root), "utf8");
  const upstream = await readFile(new URL("plugins/subagents/index.ts", root), "utf8");
  const todo = await readFile(new URL("plugins/todo/index.ts", root), "utf8");
  const smartEditor = await readFile(new URL("plugins/editor/index.ts", root), "utf8");
  for (const dependency of ["pi-subagents", "@narumitw/pi-lsp"]) assert.match(upstream, new RegExp(dependency));
  // Web access is Phi's own engine now, not a bundled upstream package.
  assert.match(await readFile(new URL("plugins/web/index.ts", root), "utf8"), /registerWebTools/);
  assert.doesNotMatch(upstream, /pi-web-access/);
  assert.match(upstream, /property === "registerCommand"/);
  assert.match(upstream, /PI_SUBAGENT_MAX_DEPTH/);
  // Tool on/off lives in /tool alone. The per-family toggles were removed
  // because they duplicated it and wrote to a record that could contradict it.
  const toolPanel = await readFile(new URL("plugins/core/tool.ts", root), "utf8");
  assert.match(toolPanel, /registerCommand\("tool"/);
  for (const removed of ["websearch", "computer", "mcp"]) {
    assert.doesNotMatch(capabilities, new RegExp(`registerCommand\\("${removed}"`));
  }
  assert.doesNotMatch(capabilities, /registerCommand\("subagent-config"/);
  // Fast mode is a /tool row: /tool fast on|off|status (tests/tool-capability-integration).
  // Plain Pi exposes /fast to explain why the provider controls need Phi.
  assert.match(fast, /registerCommand\("fast"/);
  for (const verb of ["on", "off", "status"]) assert.match(fast, new RegExp(`registerCapabilityAction\\(pi, "fast", \\{ verb: "${verb}"`));
  assert.match(toolPanel, /getArgumentCompletions/);
  // brook 11-09: roles inherit the parent's model and effort, so the per-role picker is gone.
  assert.doesNotMatch(upstream, /configureSubagentRoles|registerCapabilityAction\(pi, "subagent"/);
  assert.doesNotMatch(capabilities, /critic/);
  assert.match(todo, /registerCommand\("todo"/);
  assert.doesNotMatch(todo, /registerCommand\("todos"/);
  assert.match(todo, /Usage: \/todo \[on\|off\]/);
  assert.match(todo, /name: "update_plan"/);
  assert.match(todo, /getArgumentCompletions/);
  assert.doesNotMatch(smartEditor, /registerHistoryCompletion|historySuggestion/, "no history-based suggestions");
  assert.match(smartEditor, /CURSOR_MARKER/);
  assert.match(smartEditor, /editorTheme\.selectList\.description/);
  assert.doesNotMatch(smartEditor, /uiTheme\.fg/);
  assert.match(smartEditor, /super\(tui, editorTheme, keybindings\)/);
  await access(new URL("plugins/question/index.ts", root));
});

/**
 * The command list is the user-facing surface, so its size is a contract, not
 * an implementation detail. Verbs live under a parent command instead of
 * claiming another top-level name.
 */

/**
 * Computer use is a `/tool` capability, so its maintenance actions are verbs on
 * that row. A second top-level command would name one optional capability in
 * the command list twice over.
 */


// tools 12-24: "THIRD_PARTY_NOTICES.md on main only links to projects": copied code needs its copyright and licence text.
test("copied code carries its upstream copyright and licence text", async () => {
  const notices = await readFile(new URL("THIRD_PARTY_NOTICES.md", root), "utf8");
  const copied = { "Pi": "2026 Earendil Inc.", "pi-computer-use": "2026 Zane Chee", "omp (oh-my-pi)": "2025-2026 Can Bölük", "perfect-freehand": "2021 Stephen Ruiz Ltd" };
  for (const [name, holder] of Object.entries(copied)) {
    const section = notices.split("\n### ").find(s => s.startsWith(name + " ") || s.startsWith(name + "\n"));
    assert.ok(section, name);
    assert.ok(section.includes(`Copyright (c) ${holder}`), `${name}: copyright`);
    assert.match(section, /Permission is hereby granted[\s\S]*THE SOFTWARE IS PROVIDED "AS IS"/, `${name}: licence text`);
  }
});

// brook 12-24 approved MIT for our own code.
test("our own code is MIT", async () => {
  assert.equal(JSON.parse(await readFile(new URL("package.json", root), "utf8")).license, "MIT");
  assert.match(await readFile(new URL("LICENSE", root), "utf8"), /^MIT License\n\nCopyright \(c\) 2026 Brook Tang\n/);
});
