// @area background/subagents @speed commit
// brook 2026-05-13: "Subagents get the same tools as the parent session: add tool_search
// to children the same way as codemode" — helpers could not reach deferred tools.
import test from "node:test";
import assert from "node:assert/strict";
import { createDefaultChildSessionFactory } from "../../plugins/subagents/backend/src/runs/shared/child-session.js";

const STOP = new Error("stop after loader");
const launchFor = (overrides = {}) => ({ cwd: process.cwd(), runtime: {}, extensionPaths: [], hooks: [], storage: { kind: "memory" }, ...overrides });
async function childFactories(launch) {
  let seen;
  const pi = {
    ModelRuntime: { create: async () => ({}) },
    SettingsManager: { create: () => ({ getTheme: () => undefined }) },
    createCodemodeExtension: () => () => {},
    createToolSearchExtension: () => () => {},
    DefaultResourceLoader: class { constructor(options) { seen = options; throw STOP; } },
  };
  const factory = createDefaultChildSessionFactory({ loadPiCodingAgent: async () => pi });
  await assert.rejects(factory.create(launch), error => error === STOP);
  return seen.extensionFactories.map(f => f.name);
}

test("a child session loads Pi's tool_search like the parent CLI does", async () => {
  assert.ok((await childFactories(launchFor())).includes("tool_search"));
  assert.ok((await childFactories(launchFor({ tools: ["read", "tool_search"] }))).includes("tool_search"));
});

test("a child without tool_search in its allowlist, or with it excluded, does not get it", async () => {
  assert.ok(!(await childFactories(launchFor({ tools: ["read"] }))).includes("tool_search"));
  assert.ok(!(await childFactories(launchFor({ excludeTools: ["tool_search"] }))).includes("tool_search"));
});
