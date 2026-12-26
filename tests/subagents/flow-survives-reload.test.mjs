// @area job/subagents @speed pr
// brook 11-09: "after a reload, subagents end up paused with operation aborted". Rule: a reload
// (/rc reload: abort the turn, session_shutdown "reload", session_start "reload") must not kill or
// pause running subagents; they keep running and report completion to the reloaded session as usual.
// Loads plugins/subagents through Pi's real extension loader; the child model is the deterministic local fake in
// tests/fixtures/fake-model-server.mjs (pi-subagents 0.87 runs children in-process), so no real model is used.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { startFakeModel } from '../fixtures/fake-model-server.mjs';

for (const key of Object.keys(process.env)) if (key.startsWith('PI_')) delete process.env[key];
const root = mkdtempSync(join(tmpdir(), 'phi-survive-reload-'));
process.env.PI_SUBAGENTS_TEMP_ROOT = join(root, 'subagents');
process.env.PI_CODING_AGENT_DIR = join(root, 'agent');
const fake = await startFakeModel(process.env.PI_CODING_AGENT_DIR);

const pi = await import('../../node_modules/@earendil-works/pi-coding-agent/dist/index.js');
const { loadExtensions } = await import('../../node_modules/@earendil-works/pi-coding-agent/dist/core/extensions/loader.js');
const noop = () => {};
const models = { getAvailable: () => [], getAll: () => [], find: () => undefined, getError: () => undefined, refresh: async () => {} };

test.after(() => {
  fake.close();
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
});

async function startRuntime(sessionManager, reason) {
  const loaded = await loadExtensions([resolve('plugins/subagents/index.ts')], root, pi.createEventBus());
  assert.deepEqual(loaded.errors, []);
  const runner = new pi.ExtensionRunner(loaded.extensions, loaded.runtime, root, sessionManager, models);
  const delivered = [];
  runner.bindCore(
    { sendMessage: (message, options) => delivered.push({ ...message, options }), sendUserMessage: noop, appendEntry: noop, setSessionName: noop, getSessionName: () => undefined, setLabel: noop, getActiveTools: () => [], getAllTools: () => [], getSettings: () => ({}), setActiveTools: noop, refreshTools: noop, getCommands: () => [], setModel: async () => false, getThinkingLevel: () => 'off', setThinkingLevel: noop },
    { getModel: () => undefined, getScopedModels: () => [], isIdle: () => true, isProjectTrusted: () => true, getSignal: () => undefined, abort: noop, hasPendingMessages: () => false, shutdown: noop, getContextUsage: () => undefined, compact: noop, getSystemPrompt: () => '', executeTool: async () => { throw new Error('not available'); }, getCallableTools: () => [] },
    { registerProvider: noop, unregisterProvider: noop },
  );
  // A TUI host: pi-subagents 0.87 auto-resumes a reload-interrupted workflow only when the session has a UI.
  const ui = { getEditorText: () => '', getToolsExpanded: () => false, theme: { fg: (_c, t) => t, bold: t => t }, getAllThemes: () => [] };
  for (const k of ['select', 'confirm', 'input', 'notify', 'onTerminalInput', 'setStatus', 'setWorkingMessage', 'setWorkingVisible', 'setWorkingIndicator', 'setHiddenThinkingLabel', 'setWidget', 'setFooter', 'setHeader', 'setTitle', 'custom', 'pasteToEditor', 'setEditorText', 'editor', 'addAutocompleteProvider', 'setEditorComponent', 'getEditorComponent', 'getTheme', 'setTheme', 'setToolsExpanded', 'requestRender']) ui[k] ??= noop;
  runner.setUIContext(ui, 'tui');
  await runner.emit({ type: 'session_start', reason });
  const tool = loaded.extensions[0].tools.get('subagent').definition;
  return {
    delivered,
    run: (params, signal) => tool.execute(`call-${Math.random()}`, params, signal, noop, runner.createContext()),
    // AgentSession.reload: session_shutdown "reload", then the old runner goes stale.
    reloadAway: async () => { await runner.emit({ type: 'session_shutdown', reason: 'reload' }); runner.invalidate(); },
    shutdown: reason => runner.emit({ type: 'session_shutdown', reason }),
  };
}

const logged = fake.logged;
async function until(label, check, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await new Promise(done => setTimeout(done, 50));
  }
}

test('reload mid-run: single and parallel subagents keep running and report completion to the reloaded session', async () => {
  const session = pi.SessionManager.inMemory(root);
  const before = await startRuntime(session, 'startup');
  const turn = new AbortController();
  await before.run({ action: 'start', tasks: [{ agent: 'worker', task: 'fake-task:solo sleep:1500' }] }, turn.signal);
  await before.run({ action: 'start', tasks: [
    { agent: 'worker', task: 'fake-task:left sleep:1500' },
    { agent: 'scout', task: 'fake-task:right sleep:1500' },
  ] }, turn.signal);
  await until('all children to start', () => ['solo', 'left', 'right'].every(name => logged('start', name).length === 1));

  turn.abort();
  await before.reloadAway();
  const after = await startRuntime(session, 'reload');

  await until('every child to finish', () => ['solo', 'left', 'right'].every(name => logged('finish', name).length === 1));
  const text = () => after.delivered.map(message => String(message.content)).join('\n');
  await until('completions delivered to the reloaded session', () => /done solo/.test(text()) && /done left/.test(text()) && /done right/.test(text()));
  // 0.87: the reload stops only the workflow wrapper and auto-resumes it; that notice is drawn as one quiet
  // "re-attached" line (plugins/subagents/subagent-widget.ts reattachedLine), never a red stop. Nothing else stops.
  const { reattachedLine } = await import('../../plugins/subagents/subagent-widget.ts');
  const loud = after.delivered.filter(m => /stopped|paused|aborted/i.test(String(m.content)) && !reattachedLine(m.details));
  assert.deepEqual(loud.map(m => String(m.content).slice(0, 200)), []);
  for (const name of ['solo', 'left', 'right']) assert.equal(logged('start', name).length, 1, `${name} is not relaunched`);
  await after.shutdown('quit');
});

// 2026-12-26: a subagent ended just before its session restarted; its result was saved, but the parent never went on (3 of 3).
const saved = async (name, reason, stopReason = 'stop') => {
  const session = pi.SessionManager.inMemory(root);
  session.appendMessage({ role: 'user', content: 'go', timestamp: 1 });
  session.appendMessage({ role: 'assistant', content: [{ type: 'text', text: 'waiting' }], stopReason, timestamp: 2 });
  const before = await startRuntime(session, 'startup');
  await before.run({ action: 'start', tasks: [{ agent: 'worker', task: `fake-task:${name} sleep:700` }] }, new AbortController().signal);
  await until(`${name} to start`, () => logged('start', name).length === 1);
  await before.reloadAway();
  await until(`${name} to finish with no session there`, () => logged('finish', name).length === 1);
  await new Promise(done => setTimeout(done, 1500));
  const after = await startRuntime(session, reason), mine = () => after.delivered.filter(m => String(m.content).includes(`done ${name}`));
  await until(`the result of ${name}`, () => mine().length);
  await new Promise(done => setTimeout(done, 500));
  await after.shutdown('quit');
  return mine().map(m => m.options?.triggerTurn);
};
test('a result saved while the session was away is given once and starts a turn after a reload', async () => {
  assert.deepEqual(await saved('away', 'reload'), [true]);
});
test('it starts no turn in a session opened again later, or when the parent was stopped with Esc', async () => {
  assert.deepEqual(await saved('later', 'startup'), [false]);
  assert.deepEqual(await saved('esc', 'reload', 'aborted'), [false]);
});
