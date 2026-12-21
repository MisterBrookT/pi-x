// @area models @speed commit
// @passes-on-base the account pin (route) fields were dropped from fixtures; behavior unchanged
import "./phi-host.mjs";
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { recordUsage, usage } from '../../plugins/account/accounts.ts';

test('usage writes go to phi.db and leave no temporary files', async t => {
  const home = await mkdtemp(join(tmpdir(), 'phi-accountkit-'));
  const previous = process.env.PHI_HOME;
  process.env.PHI_HOME = home;
  t.after(async () => {
    if (previous === undefined) delete process.env.PHI_HOME;
    else process.env.PHI_HOME = previous;
    await rm(home, { recursive: true, force: true, maxRetries: 5 });
  });
  recordUsage('own', { left: 42 });
  recordUsage('own', { coolUntil: 100 });
  assert.equal(usage().own.left, 42);
  assert.equal(usage().own.coolUntil, 100);
  assert.deepEqual((await readdir(home)).filter(f => !f.startsWith('phi.db')).sort(), [], 'brook 11-20: readings in phi.db; 12-06: no pin is written anywhere');
});
