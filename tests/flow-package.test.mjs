// @area tools @speed commit
// brook 2026-12-11: "every extra extension like subagents should move to phi-brook": these cases moved from phi's tests/flow-package.test.mjs with the plugins they test.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { EventEmitter } from "node:events";
const root=new URL("../",import.meta.url);
// brook 2026-11-24/25: goal and pin go; todo stays ("todo is absolutely good").
test("Phi exposes only its focused capability set",async()=>{const j=JSON.parse(await readFile(new URL("package.json",root)));const e=j.pi.extensions.join("\n");for(const x of ["./plugins/subagents/index.ts","./plugins/job/index.ts","./plugins/todo/index.ts"]) assert.ok(e.includes(x));for(const gone of ["goal","artifacts"]) assert.ok(!e.includes(`./plugins/${gone}/`),gone);assert.equal(j["pi-subagents"],undefined);assert.equal(j.pi.skills,undefined);});

/** What a plugin registers on a fake Pi. `host`: what the Phi app adds for that plugin; without it, plain Pi. */
async function registered(name, host) {
  const { default: plugin } = await import(`../plugins/${name}/index.ts`);
  const tools = new Map(), commands = new Map(), bus = new EventEmitter();
  const events = { on: (n, f) => { bus.on(n, f); }, emit: (n, d) => { bus.emit(n, d); } }; // Pi's own bus would load all of Pi
  if (host) events.on(`phi:host:${name}`, part => Object.assign(part, host));
  const known = { events, registerTool: t => tools.set(t.name, t), registerCommand: (n, c) => commands.set(n, c) };
  const pi = new Proxy(known, { get: (o, k) => o[k] ?? (() => {}) });
  plugin(pi);
  return { pi, commands, names: { commands: [...commands.keys()].sort(), tools: [...tools.keys()].sort() } };
}

// brook 2026-12-25 (OVER-TESTS.md row 10): "rewrite as behaviour first". Subagents: tests/subagents/flow-upstream-wait.test.mjs;
// phi's own /tool: tests/core/flow-tool-capability-integration.test.mjs;
// the editor: tests/editor/smart-editor.test.mjs.
test("slash commands stay minimal: each plugin registers only these commands and tools", async () => {
  const want = {
    "fast-mode": { commands: ["fast"], tools: [] },
    question: { commands: [], tools: ["question"] },
    todo: { commands: ["todo"], tools: ["update_plan"] },
    web: { commands: [], tools: ["fetch_content", "web_search"] },
  };
  for (const [name, names] of Object.entries(want)) assert.deepEqual((await registered(name)).names, names, name);
});

test("under the Phi app fast mode has no command of its own: on, off and status are actions of its /tool row", async () => {
  const { host } = await import("../plugins/fast-mode/host.ts"), actions = [];
  const { pi, names } = await registered("fast-mode", host());
  assert.deepEqual(names, { commands: [], tools: [] });
  pi.events.emit("phi:capability-actions:query", { capabilityId: "fast", actions }); // what /tool asks
  assert.deepEqual(actions.map(a => a.verb).sort(), ["off", "on", "status"]);
});

test("/todo completes on and off and answers anything else with its usage", async () => {
  const { commands } = await registered("todo"), todo = commands.get("todo"), said = [];
  assert.deepEqual(todo.getArgumentCompletions("o").map(o => o.value), ["on", "off"]);
  assert.equal(todo.getArgumentCompletions("x"), null);
  await todo.handler("maybe", { ui: { notify: (...a) => said.push(a) } });
  assert.deepEqual(said, [["Usage: /todo [on|off]", "error"]]);
});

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
