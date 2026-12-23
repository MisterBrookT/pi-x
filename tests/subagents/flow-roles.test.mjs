// @area job/subagents @speed pr
// brook 11-09: "redo the subagent roles after Codex's design. The child keeps the parent's config; a role is a small override."
// Two roles, worker and scout. Child = the parent's same system prompt + the same tools + a few role lines;
// effort always equals the parent's; an optional per-task model (brook 12-18: any signed-in model, flow-scout-model.test.mjs); fresh context by default.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createJiti } from 'jiti';
import { setKnobs } from '../helpers/knobs-file.mjs';
setKnobs(undefined); // a temp PHI_HOME with no config: the knob defaults
// Isolated Pi agent dir by default: brook's own settings.json enabledModels must not scope these fake models in or out.
const defaultAgentDir = mkdtempSync(join(tmpdir(), 'phi-roles-default-'));
process.env.PI_CODING_AGENT_DIR = defaultAgentDir;

import { hostServices } from '../../plugins/shared/host-services.ts';
import { hostEvents } from '../helpers/host-events.mjs';
const host = hostServices({ events: hostEvents() }); // the installed Phi host lends the live knobs

const jiti = createJiti(import.meta.url);
const { discoverAgents } = await jiti.import('../../node_modules/pi-subagents/src/agents/agents.js');
// pi-subagents 0.87 runs children in-process through the Pi SDK: the launch is session options, not argv.
const { buildInProcessChildLaunch } = await jiti.import('../../node_modules/pi-subagents/src/runs/shared/child-launch.js');
const childLaunch = input => buildInProcessChildLaunch({ host: 'runner', childIndex: 0, ...input }).session;
const { simplifySubagent, subagentRequest, simpleSubagentDescription } = await jiti.import('../../plugins/subagents/simple-subagent.ts');

const opus = { provider: 'phi-anthropic', id: 'claude-opus-5-5' };
const family = [opus, { provider: 'phi-anthropic', id: 'claude-sonnet-5-5' }, { provider: 'phi-anthropic', id: 'claude-sonnet-5' }, { provider: 'openai', id: 'gpt-5.5' }];
// There is no built-in role list: every test that needs a role's model seeds an explicit scratch models.yaml.
const seedRoles = (text = 'worker: [phi-anthropic/claude-opus-5-5]\nscout: [phi-anthropic/claude-sonnet-5-5]\n') => writeFileSync(join(process.env.PHI_HOME, 'models.yaml'), text);
const clearRoles = () => rmSync(join(process.env.PHI_HOME, 'models.yaml'), { force: true });
const parent = thinking => ({ model: opus, thinking, available: family, knobs: host.readConfig?.().knobs });
const start = (extra = {}) => ({ action: 'start', tasks: [{ agent: 'worker', task: 'Fix tests', ...extra }] });

// brook's machine. pi-subagents 0.87 applies settings defaults and agentOverrides to package roles (the 0.63 inheritParent
// patch is gone), so settings.json carries no role overrides and no subagent model/thinking/extension defaults (checked below).
function home(t) {
  const dir = mkdtempSync(join(tmpdir(), 'phi-roles-'));
  const cwd = join(dir, 'project'); mkdirSync(cwd);
  // The worker and scout roles are the user's (hub pi/agents, linked into ~/.pi/agent/agents); the test copies a fixture copy in.
  mkdirSync(join(dir, 'agents'));
  for (const name of ['worker', 'scout']) writeFileSync(join(dir, 'agents', `${name}.md`), readFileSync(new URL(`./fixtures/${name}.md`, import.meta.url)));
  writeFileSync(join(dir, 'settings.json'), JSON.stringify({ packages: [resolve('.')], subagents: {
    agentOverrides: { reviewer: { disabled: true } },
  } }));
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  t.after(() => { if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = previous; rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); });
  return cwd;
}
test("brook's settings.json carries no role overrides or subagent defaults (0.87 would apply them to the roles)", () => {
  let settings; try { settings = JSON.parse(readFileSync(join(process.env.HOME, '.pi/agent/settings.json'), 'utf8')); } catch { return; }
  for (const name of ['worker', 'scout']) assert.equal(settings.subagents?.agentOverrides?.[name], undefined, name);
  for (const key of ['defaultModel', 'defaultThinking', 'defaultExtensions']) assert.equal(settings.subagents?.[key], undefined, key);
});
const role = (cwd, name) => discoverAgents(cwd, 'both', 'phi-anthropic').agents.find(a => a.name === name);

// brook 12-14: the child's effort is knobs.subagents.thinking (default low; flow-scout-model.test.mjs); `same` = the parent's.
test("with thinking same, the child's effort equals the parent's, at every parent level", () => {
  setKnobs({ subagents: { thinking: 'same' } });
  writeFileSync(join(process.env.PHI_HOME, 'models.yaml'), 'worker: [phi-anthropic/claude-opus-5-5]\nscout: [phi-anthropic/claude-opus-5-5]\n'); // no :thinking
  for (const level of ['high', 'minimal', 'off']) assert.equal(subagentRequest(start(), parent(level)).model, `phi-anthropic/claude-opus-5-5:${level}`);
  const parallel = subagentRequest({ action: 'start', tasks: [{ agent: 'worker', task: 'a' }, { agent: 'scout', task: 'b' }] }, parent('medium'));
  assert.match(parallel.options.script, /"model":"phi-anthropic\/claude-opus-5-5:medium"/);
  setKnobs(undefined); rmSync(join(process.env.PHI_HOME, 'models.yaml'));
});

test("roles carry no thinking of their own, even with settings that pin it", t => {
  const cwd = home(t);
  for (const name of ['worker', 'scout']) {
    const agent = role(cwd, name);
    assert.equal(agent.source, 'user');
    assert.equal(agent.thinking, undefined);
    assert.equal(agent.model, undefined);
  }
});

test("the model arg is any signed-in model; default = the role's models.yaml list", t => {
  seedRoles(); t.after(clearRoles);
  assert.equal(subagentRequest(start({ model: 'claude-sonnet-5-5' }), parent('high')).model, 'phi-anthropic/claude-sonnet-5-5:low');
  assert.equal(subagentRequest(start({ model: 'openai/gpt-5.5' }), parent('high')).model, 'openai/gpt-5.5:low');
  assert.equal(subagentRequest(start({ model: 'sonnet-5.5' }), parent('low')).model, 'phi-anthropic/claude-sonnet-5-5:low');
  assert.throws(() => subagentRequest(start({ model: 'nope' }), parent('high')), /not a signed-in model/);
  assert.equal(subagentRequest(start(), parent('high')).model, 'phi-anthropic/claude-opus-5-5:low', 'default = the worker list');
});

test("the child's system prompt is the parent's prompt plus the role text", t => {
  const cwd = home(t);
  for (const [name, line] of [['worker', /not alone in the codebase/], ['scout', /read-only[\s\S]*file:line/]]) {
    const agent = role(cwd, name);
    assert.match(agent.systemPrompt, line);
    const session = childLaunch({ ...agent, cwd, childAgentName: name });
    assert.match(session.appendSystemPrompt, line, 'appended to the base prompt, never replacing it');
    assert.equal(session.systemPrompt, undefined);
    assert.ok(!session.noContextFiles && !session.noSkills, 'base prompt + context files + skills kept');
  }
});

test("the child's tool list equals the parent's, with settings that pin tools and extensions", t => {
  const cwd = home(t);
  for (const name of ['worker', 'scout']) {
    const agent = role(cwd, name);
    assert.equal(agent.tools, undefined); assert.equal(agent.extensions, undefined);
    const session = childLaunch({ ...agent, cwd, childAgentName: name });
    assert.equal(session.tools, undefined, `${name}: no tool allowlist`);
    assert.equal(session.excludeTools, undefined, `${name}: no excluded tools`);
    // Ambient extensions (the parent's tools) stay loaded; nothing extra is added.
    assert.equal(session.ambientExtensions, true, name);
    assert.deepEqual(session.extensionPaths, [], name);
  }
});

// brook 12-14 (/pulse: workers spent up to 75% of their time waiting on CI and releases): a worker never waits on CI or
// a release (PR with auto-merge via `pr`, then finish or other work; a needed wait goes to `job`) and prints only
// failures from test runs. (The workflow worker prompt is private config; the hub checks it there.)
test('worker rules: never wait on CI or a release, a needed wait goes to job, print only test failures', t => {
  const cwd = home(t);
  for (const text of [role(cwd, 'worker').systemPrompt]) {
    assert.match(text, /Never wait on CI or a release: open the PR with auto-merge \(`pr`\) and finish, or do other work/);
    // brook 2026-12-21 (dev-loop): the wait is one background job of scripts/wait.mjs; tests: focused, then npm test once.
    assert.match(text, /one background job, `node ~\/\.phi\/live\/scripts\/wait\.mjs pr <n>/);
    assert.match(text, /run `npm test` while working and before the PR/);
    assert.match(text, /`npm run test:slow`/);
    assert.match(text, /Print only failures from test runs/);
  }
  assert.match(role(cwd, 'scout').systemPrompt, /Never wait on CI or a release; print only failures/);
});

test('the tool description carries the briefing rules the parent must follow', () => {
  for (const rule of [/owns|ownership/i, /not alone/, /done means/i, /specific, well-scoped questions/, /in parallel/, /trust/i, /model/])
    assert.match(simpleSubagentDescription, rule);
  assert.doesNotMatch(simpleSubagentDescription, /brook|own words/, 'no names in tool text');
});

test('the default context is fresh: no role prefers fork and the wrapper always sends fresh', t => {
  const cwd = home(t);
  for (const name of ['worker', 'scout']) assert.equal(role(cwd, name).defaultContext, undefined);
  assert.equal(subagentRequest(start(), parent('high')).context, 'fresh');
});

test('execute fills the parent model and effort from the live session', async t => {
  seedRoles(); t.after(clearRoles);
  let sent;
  const tool = simplifySubagent({ name: 'subagent', execute: async (_id, params) => { sent = params; return { content: [] }; } }, () => 'xhigh');
  await tool.execute('t', start(), undefined, undefined, { model: opus, modelRegistry: { getAvailable: () => family } });
  assert.equal(sent.model, 'phi-anthropic/claude-opus-5-5:low', 'effort = knobs.subagents.thinking (default low)');
});

// brook 11-09 (live check failed): "child = the parent's same system prompt + AGENTS file + same tools/permissions,
// model = the parent's, effort = the parent's." Build the child's session the way the background runner launches it.
const { rewriteSubagentPrompt } = await jiti.import('../../node_modules/pi-subagents/src/runs/shared/subagent-prompt-runtime.js');
function launch(cwd, name, request) {
  const agent = role(cwd, name);
  return childLaunch({ ...agent, model: request.model, cwd, childAgentName: name });
}

test('the spawned child gets the parent model and effort, the same extensions, and the global agent-dir instructions', async t => {
  seedRoles(); t.after(clearRoles);
  const cwd = home(t);
  const globalFile = join(process.env.PI_CODING_AGENT_DIR, 'AGENTS' + '.md');
  let sent;
  // The parent sits on Auto routed to Opus 5.5 at high: the child runs Opus 5.5 at high, not Auto at the default.
  // (brook 11-20, cb216985: scouts default to the family's Sonnet; that is subagent-scout-model.test.mjs.)
  const tool = simplifySubagent({ name: 'subagent', execute: async (_id, p) => { sent = p; return { content: [] }; } }, () => 'high', () => opus);
  for (const name of ['worker', 'scout']) {
    await tool.execute('t', { action: 'start', tasks: [{ agent: name, task: 'x' }] }, undefined, undefined, { model: { provider: 'phi-auto', id: 'auto' }, modelRegistry: { getAvailable: () => family } });
    const want = name === 'scout' ? 'phi-anthropic/claude-sonnet-5-5:low' : 'phi-anthropic/claude-opus-5-5:low';
    assert.equal(sent.model, want);
    const session = launch(cwd, name, sent);
    assert.equal(session.model, want);
    assert.ok(session.tools === undefined && session.excludeTools === undefined && !session.noContextFiles && !session.noSkills, name);
    assert.equal(session.ambientExtensions, true, `${name}: the same extensions`);
    assert.equal(session.runtime.inheritGlobalContext, true, `${name}: global instructions kept`);
    const prompt = `<project_context>\n<project_instructions path="${globalFile}">\n# global\n</project_instructions>\n</project_context>`;
    assert.match(rewriteSubagentPrompt(prompt, { inheritProjectContext: true, inheritGlobalContext: true, inheritSkills: true }), /# global/);
  }
});
