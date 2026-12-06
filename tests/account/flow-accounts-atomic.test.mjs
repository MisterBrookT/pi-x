// @area models @speed commit
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setChoice, choice, recordUsage, usage } from '../../plugins/account/accounts.ts';
import { phiState } from "../helpers/phi-state.mjs";

test('route and usage writes replace whole files without leftover temporary files', async t => {
  const home = await mkdtemp(join(tmpdir(), 'phi-accountkit-'));
  const previous = process.env.PHI_HOME;
  process.env.PHI_HOME = home;
  t.after(async () => {
    if (previous === undefined) delete process.env.PHI_HOME;
    else process.env.PHI_HOME = previous;
    await rm(home, { recursive: true, force: true, maxRetries: 5 });
  });
  setChoice('own');
  setChoice('auto');
  recordUsage('own', { left: 42 });
  recordUsage('own', { coolUntil: 100 });
  assert.equal(choice(), 'auto');
  assert.equal((phiState(home, "claude-route") + "\n"), 'auto\n');
  assert.equal(usage().own.left, 42);
  assert.equal(usage().own.coolUntil, 100);
  assert.deepEqual((await readdir(home)).filter(f => !f.startsWith('phi.db')).sort(), ['config.json'], 'brook 11-20: the pin in config.json, readings in phi.db');
});
