// @area job/subagents @speed pr
// tools 2026-12-26: four worker reports it had handled came back as new turns after every phi release. pi-subagents knows a report by its
// exact text, and we had put a model line into it, so it never saw that the report was delivered. pi-subagents itself runs here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { startFakeModel } from '../fixtures/fake-model-server.mjs';

for (const key of Object.keys(process.env)) if (key.startsWith('PI_')) delete process.env[key];
const root = mkdtempSync(join(tmpdir(), 'report-once-'));
process.env.PI_SUBAGENTS_TEMP_ROOT = join(root, 'subagents');
process.env.PHI_SUBAGENT_RUNS_DIR = join(root, 'subagents', 'async-subagent-runs');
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

async function startRuntime(sessionManager, reason, { dropped = false } = {}) {
  const loaded = await loadExtensions([resolve('plugins/subagents/index.ts')], root, pi.createEventBus());
  assert.deepEqual(loaded.errors, []);
  const runner = new pi.ExtensionRunner(loaded.extensions, loaded.runtime, root, sessionManager, models);
  const delivered = [];
  runner.bindCore(
    { sendMessage: (message, options) => {
      delivered.push({ ...message, options });
      if (dropped) return; // Pi queued it, and the session ended before its turn began
      sessionManager.appendCustomMessageEntry(message.customType, message.content, message.display, message.details);
      if (options?.triggerTurn) void runner.emit({ type: 'message_start', message: { role: 'custom', ...message } });
    }, sendUserMessage: noop, appendEntry: (type, data) => sessionManager.appendCustomEntry(type, data), setSessionName: noop, getSessionName: () => undefined, setLabel: noop, getActiveTools: () => [], getAllTools: () => [], getSettings: () => ({}), setActiveTools: noop, refreshTools: noop, getCommands: () => [], setModel: async () => false, getThinkingLevel: () => 'off', setThinkingLevel: noop },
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

const reports = h => h.delivered.filter(m => m.customType === 'subagent-notify');
const pending = s => s.getBranch().filter(e => e.type === 'custom' && e.customType === 'subagent-notify-pending');
const wait = ms => new Promise(done => setTimeout(done, ms));
function newSession() {
  const session = pi.SessionManager.create(root, join(root, 'sessions'));
  session.appendMessage({ role: 'user', content: 'go', timestamp: 1 });
  session.appendMessage({ role: 'assistant', content: [{ type: 'text', text: 'waiting' }], stopReason: 'stop', timestamp: 2 });
  return session;
}
/** A new process on the same session file: what pi-subagents keeps in memory per session is gone. */
const reopen = s => pi.SessionManager.open(s.getSessionFile(), join(root, 'sessions'));
/** Run a worker to its end; its session file says that it moved to another model, so its report has a model line. */
async function finish(h, name) {
  await h.run({ action: 'start', tasks: [{ agent: 'worker', task: `fake-task:${name} sleep:1500` }] }, new AbortController().signal);
  await until(`${name} to start`, () => logged('start', name).length === 1);
  const { runsDir } = await import('../../plugins/subagents/subagent-widget.ts');
  const file = await until('its session file', () => (existsSync(runsDir()) ? readdirSync(runsDir()) : []).flatMap(id => {
    try { const s = JSON.parse(readFileSync(join(runsDir(), id, 'status.json'), 'utf8')); return s.steps?.[0]?.status === 'running' && existsSync(s.steps[0].sessionFile ?? '') ? [s.steps[0].sessionFile] : []; } catch { return []; }
  })[0]);
  appendFileSync(file, `${JSON.stringify({ type: 'custom', customType: 'phi-model-note', id: 'note0001', parentId: null, timestamp: new Date().toISOString(), data: { text: 'moved to opus' } })}\n`);
  await until(`the report of ${name}`, () => reports(h).length);
}

test('a report with a model line is given once, however often the session restarts', async () => {
  let session = newSession(), h = await startRuntime(session, 'startup');
  await finish(h, 'once');
  const [first] = reports(h);
  await wait(300); await h.shutdown('quit');
  for (let i = 0; i < 2; i++) {
    session = reopen(session); h = await startRuntime(session, 'startup'); await wait(500);
    assert.equal(reports(h).length, 0, `restart ${i + 1}`); await h.shutdown('quit');
  }
  assert.equal(pending(session).length, 0, 'nothing is left to send');
  assert.equal(first.details.modelNote, 'Model: moved to opus');
  assert.doesNotMatch(first.content, /^Model/m, 'the text stays as pi-subagents sent it');
});

test('a report whose turn never started is given at the next start, once', async () => {
  let session = newSession(), h = await startRuntime(session, 'startup', { dropped: true });
  await finish(h, 'dropped'); await wait(300); await h.shutdown('quit'); assert.equal(pending(session).length, 1);
  session = reopen(session); h = await startRuntime(session, 'startup');
  await until('the report', () => reports(h).length); await wait(500);
  assert.deepEqual(reports(h).map(m => m.options?.triggerTurn), [true]); await h.shutdown('quit');
  session = reopen(session); h = await startRuntime(session, 'startup'); await wait(500); assert.equal(reports(h).length, 0); await h.shutdown('quit');
});

// Sessions of 2026-12-26 hold reports with the line in their text, and a pending copy without it.
test('a copy saved by the version before is not given again, and does not hold up the next report', async () => {
  let session = newSession();
  const runs = id => ({ runs: [{ runId: id, agent: 'worker', status: 'completed' }] }), text = 'Background task completed: **worker**\n\nworker:\nold answer\n\nParent action: go on';
  const copy = id => session.appendCustomEntry('subagent-notify-pending', { message: { customType: 'subagent-notify', content: text, display: false, details: runs(id) } });
  session.appendCustomMessageEntry('subagent-notify', text.replace('\n', '\nModel: auto: opus 5.6\n'), true, runs('told')); copy('told');
  session = reopen(session); let h = await startRuntime(session, 'startup'); await wait(300);
  assert.equal(reports(h).length, 0);
  await finish(h, 'after'); assert.equal(reports(h)[0].options?.triggerTurn, true); await h.shutdown('quit');
  assert.equal(pending(session).length, 1, 'the old copy is not saved again');
  // The same words from another run are another report.
  session = newSession(); session.appendCustomMessageEntry('subagent-notify', text.replace('\n', '\nModel: auto: opus 5.6\n'), true, runs('told')); copy('other');
  session = reopen(session); h = await startRuntime(session, 'startup'); await until('the other report', () => reports(h).length === 1); await h.shutdown('quit');
});
