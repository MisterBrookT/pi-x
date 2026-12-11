// @area background/subagents @speed pr
// pi-subagents 0.87 ships workflow reuse and reload re-attach itself (workflow-reuse.js, auto-resume), so the Phi
// backport is gone (brook 11-10 "see what patch we have, do they necessary?"). What stays Phi's: a multi-task start
// launches children as durable background runners; Phi owns the package now (plugins/subagents/backend, brook 11-21).
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createJiti } from 'jiti';
import { subagentRequest } from '../../plugins/subagents/simple-subagent.ts';

const jiti = createJiti(import.meta.url);
const { prepareWorkflowLaunchParams } = await jiti.import('../../plugins/subagents/backend/src/runs/foreground/subagent-executor.js');

test('phi multi-task start launches a workflow whose children default to durable runners', () => {
  const request = subagentRequest({ action: 'start', tasks: [{ agent: 'scout', task: 'A' }, { agent: 'scout', task: 'B' }] });
  const children = JSON.parse(request.options.script.match(/runs\.all\((.*)\);$/)[1]);
  const { options: _options, async: _async, ...defaults } = request;
  for (const child of children) {
    const launch = prepareWorkflowLaunchParams(defaults, child, 'wf-1', child.key);
    assert.equal(launch.workflowAwaitAsync, true, child.key);
    assert.notEqual(launch.async, false, child.key);
  }
});

