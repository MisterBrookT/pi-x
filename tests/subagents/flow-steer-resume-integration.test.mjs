// @area job/subagents @speed nightly @real (12-02: needs real pi, keychain, ffmpeg or live runtime; fails without them on the DGX runner)
// 4u for brook, 2026-11-12 ("yes. agreed. do all."): steer continues a done AND a paused (stopped) run by resuming
// the child's session with the message. bf17437 missed it on real children: the real tool THROWS its
// "cannot be steered" error (finalizeToolResult) instead of returning isError, so the fallback never ran.
// Real async children through the installed pi-subagents and Pi's extension loader; the model is the local fake.
import '../helpers/real-temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createJiti } from 'jiti';
import { startFakeModel } from '../fixtures/fake-model-server.mjs';
import { childStart, startTrend } from '../helpers/child-start.mjs';

for (const key of Object.keys(process.env)) if (key.startsWith('PI_')) delete process.env[key];
const root = mkdtempSync(join(tmpdir(), 'phi-steer-resume-'));
process.env.PI_SUBAGENTS_TEMP_ROOT = join(root, 'subagents');
process.env.PI_CODING_AGENT_DIR = join(root, 'agent');
const fake = await startFakeModel(process.env.PI_CODING_AGENT_DIR);
const pi = await import('../../node_modules/@earendil-works/pi-coding-agent/dist/index.js');
const { loadExtensions } = await import('../../node_modules/@earendil-works/pi-coding-agent/dist/core/extensions/loader.js');
const { simplifySubagent } = await createJiti(import.meta.url).import('../../plugins/subagents/simple-subagent.ts');
// A resumed child still writes when its test is over: let every runner end first, or it makes the removed folder again.
const running = () => dir().some(f => { try { process.kill(JSON.parse(readFileSync(f, 'utf8')).pid, 0); return true; } catch { return false; } });
test.after(async () => { await until('runners ended', () => !running()).catch(e => console.log(e.message)); fake.close(); try { rmSync(root, { recursive: true, force: true, maxRetries: 5 }); } catch {} });

const noop = () => {};
const models = { getAvailable: () => [], getAll: () => [], find: () => undefined, getError: () => undefined, refresh: async () => {} };
async function runtime() {
  const loaded = await loadExtensions([resolve('node_modules/pi-subagents/index.js')], root, pi.createEventBus());
  assert.deepEqual(loaded.errors, []);
  const runner = new pi.ExtensionRunner(loaded.extensions, loaded.runtime, root, pi.SessionManager.inMemory(root), models);
  runner.bindCore(
    { sendMessage: noop, sendUserMessage: noop, appendEntry: noop, setSessionName: noop, getSessionName: () => undefined, setLabel: noop, getActiveTools: () => [], getAllTools: () => [], getSettings: () => ({}), setActiveTools: noop, refreshTools: noop, getCommands: () => [], setModel: async () => false, getThinkingLevel: () => 'off', setThinkingLevel: noop },
    { getModel: () => undefined, getScopedModels: () => [], isIdle: () => true, isProjectTrusted: () => true, getSignal: () => undefined, abort: noop, hasPendingMessages: () => false, shutdown: noop, getContextUsage: () => undefined, compact: noop, getSystemPrompt: () => '' },
    { registerProvider: noop, unregisterProvider: noop },
  );
  await runner.emit({ type: 'session_start', reason: 'startup' });
  const tool = simplifySubagent(loaded.extensions[0].tools.get('subagent').definition);
  return (params) => tool.execute(`c-${Math.random()}`, params, new AbortController().signal, noop, runner.createContext());
}
// 11-17: a recursive scan can race a lock dir removed mid-walk (ENOENT, seen in npm run check); that poll sees nothing and the next retries.
const dir = () => { const d = join(process.env.PI_SUBAGENTS_TEMP_ROOT); let all; try { all = readdirSync(d, { recursive: true }); } catch (e) { if (e.code === 'ENOENT') return []; throw e; } return all.filter(f => String(f).endsWith('status.json')).map(f => join(d, String(f))); };
const status = id => dir().map(f => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return {}; } }).find(s => s.runId === id);
const state = id => status(id)?.state;
async function until(label, check, ms = 20000) { const end = Date.now() + ms; for (;;) { const v = check(); if (v) return v; if (Date.now() > end) throw new Error(`timed out: ${label} ${JSON.stringify(fake.events)}`); await new Promise(r => setTimeout(r, 50)); } }
const runId = r => r.details?.asyncId ?? r.content?.map(c => c.text).join('\n').match(/\b([0-9a-f]{8}[0-9a-f-]*)\b/)?.[1];

test('steer on a real done run resumes the child with the message', async () => {
  const run = await runtime();
  const started = await run({ action: 'start', tasks: [{ agent: 'scout', task: 'fake-task:doneone sleep:50' }] });
  const id = runId(started); assert.ok(id, JSON.stringify(started.content));
  await childStart('start', () => fake.logged('start', 'doneone').length === 1, () => status(id));
  await until('child done', () => state(id) === 'complete');
  const out = await run({ action: 'steer', id, message: 'one more thing' });
  assert.notEqual(out.isError, true, JSON.stringify(out.content));
  await childStart('resume', () => fake.logged('start', 'doneone').length === 2, () => status(runId(out)));
});

test('steer on a real paused (stopped) run resumes it too', async () => {
  const run = await runtime();
  const id = runId(await run({ action: 'start', tasks: [{ agent: 'scout', task: 'fake-task:pausedone sleep:8000' }] }));
  await childStart('start', () => fake.logged('start', 'pausedone').length === 1, () => status(id));
  await run({ action: 'stop', id });
  await until('child stopped', () => !['running', 'queued'].includes(state(id)));
  const out = await run({ action: 'steer', id, message: 'carry on' });
  assert.notEqual(out.isError, true, JSON.stringify(out.content));
  await childStart('resume', () => fake.logged('start', 'pausedone').length === 2, () => status(runId(out)));
});

test('starts and resumes are not slow as a rule: the median of the last 7 nights is 20 s or less', () => {
  for (const kind of ['start', 'resume']) { const t = startTrend(kind); console.log(t.text); assert.ok(!t.red, t.text); }
});
