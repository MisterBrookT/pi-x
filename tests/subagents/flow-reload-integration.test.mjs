// @area background/subagents @speed pr
// Integration regression: a same-session reload keeps workflow children running (stock in pi-subagents 0.87).
// Loads the installed pi-subagents extension through Pi's real extension loader and ExtensionRunner and
// launches a real workflow whose children run in the real detached background runner. 0.87 runs each child
// in-process through the Pi SDK, so the model is a deterministic local fake (an OpenAI-compatible server in
// models.json): the task text decides how long the child "works" (`sleep:<ms>`), and every start and finish is logged.
// It never triggers a real session /reload; it emits the same session events the host emits.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { startFakeModel } from '../fixtures/fake-model-server.mjs';
import * as fsModule from 'node:fs';
const require_fs = () => fsModule;
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

// Running inside a pi-subagents child leaks PI_* env (e.g. PI_SUBAGENT_CHILD=1 disables the extension).
for (const key of Object.keys(process.env)) if (key.startsWith('PI_')) delete process.env[key];
const root = mkdtempSync(join(tmpdir(), 'phi-reload-integration-'));
process.env.PI_SUBAGENTS_TEMP_ROOT = join(root, 'subagents');
process.env.PI_CODING_AGENT_DIR = join(root, 'agent');
const fake = await startFakeModel(process.env.PI_CODING_AGENT_DIR);
const fakeEvents = fake.events;

const pi = await import('../../node_modules/@earendil-works/pi-coding-agent/dist/index.js');
const { loadExtensions } = await import('../../node_modules/@earendil-works/pi-coding-agent/dist/core/extensions/loader.js');
const extensionPath = resolve('node_modules/pi-subagents/index.js');
const spawnedPids = new Set();

test.after(() => {
  for (const pid of spawnedPids) { try { process.kill(pid, 'SIGKILL'); } catch {} }
  fake.close();
  // Killed children may still be writing their logs; retry instead of failing on ENOTEMPTY.
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const noop = () => {};
const models = { getAvailable: () => [], getAll: () => [], find: () => undefined, getError: () => undefined, refresh: async () => {} };

// One extension runtime bound to a session, as AgentSession builds it on startup and on /reload.
async function startRuntime(sessionManager, reason) {
  const loaded = await loadExtensions([extensionPath], root, pi.createEventBus());
  assert.deepEqual(loaded.errors, []);
  const runner = new pi.ExtensionRunner(loaded.extensions, loaded.runtime, root, sessionManager, models);
  runner.bindCore(
    { sendMessage: noop, sendUserMessage: noop, appendEntry: noop, setSessionName: noop, getSessionName: () => undefined, setLabel: noop, getActiveTools: () => [], getAllTools: () => [], getSettings: () => ({}), setActiveTools: noop, refreshTools: noop, getCommands: () => [], setModel: async () => false, getThinkingLevel: () => 'off', setThinkingLevel: noop },
    { getModel: () => undefined, getScopedModels: () => [], isIdle: () => true, isProjectTrusted: () => true, getSignal: () => undefined, abort: noop, hasPendingMessages: () => false, shutdown: noop, getContextUsage: () => undefined, compact: noop, getSystemPrompt: () => '', executeTool: async () => { throw new Error('not available'); }, getCallableTools: () => [] },
    { registerProvider: noop, unregisterProvider: noop },
  );
  // A TUI host: 0.87 auto-resumes a reload-interrupted workflow only when the session has a UI.
  const ui = { getEditorText: () => '', getToolsExpanded: () => false, theme: { fg: (_c, t) => t, bold: t => t }, getAllThemes: () => [] };
  for (const k of ['select', 'confirm', 'input', 'notify', 'onTerminalInput', 'setStatus', 'setWorkingMessage', 'setWorkingVisible', 'setWorkingIndicator', 'setHiddenThinkingLabel', 'setWidget', 'setFooter', 'setHeader', 'setTitle', 'custom', 'pasteToEditor', 'setEditorText', 'editor', 'addAutocompleteProvider', 'setEditorComponent', 'getEditorComponent', 'getTheme', 'setTheme', 'setToolsExpanded', 'requestRender']) ui[k] ??= noop;
  runner.setUIContext(ui, 'tui');
  const errors = [];
  runner.onError(error => errors.push(error));
  await runner.emit({ type: 'session_start', reason });
  const tool = loaded.extensions[0].tools.get('subagent').definition;
  return {
    errors,
    run: params => tool.execute(`call-${Math.random()}`, params, new AbortController().signal, noop, runner.createContext()),
    shutdown: shutdownReason => runner.emit({ type: 'session_shutdown', reason: shutdownReason }),
  };
}

const fakeLog = () => fakeEvents;
/** The detached runner process of one workflow child (status.json pid), so the stop tests can check it is gone. */
const childPid = (dir, key) => {
  const step = readJson(join(dir, 'status.json'))?.steps?.find(s => s.workflowKey === key);
  const pid = step?.runId ? readJson(join(dirname(dir), step.runId, 'status.json'))?.pid : undefined;
  if (pid) spawnedPids.add(pid);
  return pid;
};
const logged = (event, name) => fakeLog().filter(entry => entry.event === event && entry.name === name);
const readJson = path => { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return undefined; } };
const journal = dir => existsSync(join(dir, 'workflow-children.jsonl'))
  ? readFileSync(join(dir, 'workflow-children.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [];
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };

// 40 s: under full-suite load (40+ test files at once) child start alone took >20 s on 11-17.
async function until(label, check, timeoutMs = 40000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}; fake pi log: ${JSON.stringify(fakeLog())}`);
    await new Promise(done => setTimeout(done, 50));
  }
}

const script = tag => `return await runs.all([`
  + `{"key":"fast","agent":"scout","task":"fake-task:${tag}fast sleep:50"},`
  + `{"key":"slow","agent":"scout","task":"fake-task:${tag}slow sleep:4000"}]);`;

async function launchWorkflow(runtime, workflowScript) {
  const launched = await runtime.run({ options: { script: workflowScript } });
  const dir = launched.details?.asyncDir;
  assert.ok(dir, `workflow launched in the background: ${JSON.stringify(launched.content)}`);
  return dir;
}

// brook 11-09: a reload must not stop or pause running subagents. The workflow itself keeps running
// across the reload and completes with every child's result; nothing is relaunched.
test('same-session reload keeps the workflow and its running child alive; it completes without a relaunch', async () => {
  const session = pi.SessionManager.inMemory(root);
  const before = await startRuntime(session, 'startup');
  const dir = await launchWorkflow(before, script('reload'));
  await until('fast child to settle and slow child to start', () => logged('finish', 'reloadfast').length === 1 && logged('start', 'reloadslow').length === 1
    && readJson(join(dir, 'status.json'))?.steps?.some(step => step.workflowKey === 'fast' && step.status === 'completed'));

  await before.shutdown('reload');
  const after = await startRuntime(session, 'reload');
  // 0.87: the reload stops the wrapper as runtime-replaced and auto-resumes it as a new run that reuses both children.
  const resumed = await until('resumed workflow to complete', () => {
    const { readdirSync } = require_fs();
    for (const id of readdirSync(dirname(dir))) { const s = readJson(join(dirname(dir), id, 'status.json')); if (s?.mode === 'workflow' && s.state === 'complete' && s.runId !== readJson(join(dir, 'status.json'))?.runId) return s; }
  });
  assert.equal(readJson(join(dir, 'status.json')).workflow.stopCause, 'runtime-replaced');
  const done = resumed;
  const value = Object.fromEntries(done.workflow.value.map(child => [child.key, child]));
  assert.equal(value.fast.ok, true);
  assert.equal(value.slow.ok, true);
  assert.match(value.slow.output, /done reloadslow/);
  assert.equal(logged('start', 'reloadfast').length, 1, 'fast child is not launched again');
  assert.equal(logged('start', 'reloadslow').length, 1, 'slow child is not duplicated');
  assert.deepEqual([...before.errors, ...after.errors], []);
  await after.shutdown('quit');
});

// pi-subagents 0.87: leaving the session (new, quit) stops only the workflow wrapper, as a resumable run; its async
// children are durable runners and finish (brook 11-10 'no kill'). Only an explicit stop kills them (below).
for (const reason of ['new', 'quit']) {
  test(`session_shutdown reason ${reason} stops the workflow wrapper as resumable; its running child finishes`, async () => {
    const runtime = await startRuntime(pi.SessionManager.inMemory(root), 'startup');
    const dir = await launchWorkflow(runtime, script(reason));
    await until('slow child to start', () => logged('start', `${reason}slow`).length === 1 && readJson(join(dir, 'status.json'))?.steps?.some(step => step.workflowKey === 'slow' && step.runId));
    childPid(dir, 'slow');
    await runtime.shutdown(reason);
    const stopped = await until('workflow to stop', () => { const s = readJson(join(dir, 'status.json')); return s?.state === 'stopped' && s; });
    assert.equal(stopped.workflow.stopCause, 'runtime-replaced', 'a reuse source for resume');
    await until('slow child to finish', () => logged('finish', `${reason}slow`).length === 1, 10000);
  });
}

test('explicit stop of the workflow stops its running child', async () => {
  const runtime = await startRuntime(pi.SessionManager.inMemory(root), 'startup');
  const dir = await launchWorkflow(runtime, script('stop'));
  await until('slow child to start', () => logged('start', 'stopslow').length === 1&& readJson(join(dir, 'status.json'))?.steps?.some(step => step.workflowKey === 'slow' && step.runId));
  const slowPid = childPid(dir, 'slow');
  await runtime.run({ action: 'stop', id: readJson(join(dir, 'status.json')).runId });
  const stopped = await until('workflow to stop', () => { const s = readJson(join(dir, 'status.json')); return s?.state === 'stopped' && s; });
  assert.equal(stopped.workflow.stopCause, undefined);
  await until('child process to be killed', () => !alive(slowPid), 5000);
  assert.equal(logged('finish', 'stopslow').length, 0);
  await runtime.shutdown('quit');
});
