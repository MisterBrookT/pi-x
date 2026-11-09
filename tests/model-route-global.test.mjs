// brook 11-09: "the model should be stable. If opus has quota, every time it should be opus, robust. opus -> gpt -> deepseek,
// one account at a time. So every snapshot, the model and provider are the same and stable across all sessions. Within one
// account's quota, the account should also be the same, to prevent cache misses."
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const home = mkdtempSync(join(tmpdir(), 'pix-route-'));
process.env.PIX_HOME = home;
delete process.env.PIX_MODEL_CHAIN; delete process.env.PIX_CLAUDE_ROUTE;
writeFileSync(join(home, 'accounts.json'), JSON.stringify({ accounts: [{ id: 'a1', label: 'a1' }, { id: 'a2', label: 'a2' }] }));
import test from 'node:test';
import assert from 'node:assert/strict';
const { default: register, DEFAULT_CHAIN } = await import('../plugins/model-chain/index.ts');
const { readRoute } = await import('../plugins/model-chain/route.ts');
const ak = await import('../packages/accountkit/index.ts');

const models = DEFAULT_CHAIN.map(k => { const [provider, id] = k.split('/'); return { provider, id }; });
const auto = { provider: 'pix-auto', id: 'auto' };
function session() {
  const h = {}; let vm;
  const pi = { on: (n, f) => h[n] = f, registerVirtualModel: v => vm = v, setModel: async () => true, appendEntry() {}, events: { on() {} } };
  register(pi);
  const ctx = { model: auto, modelRegistry: { find: (p, id) => [...models, auto].find(m => m.provider === p && m.id === id) } };
  return {
    request() { const r = vm.route({ thinkingLevel: 'high' }, ctx); return `${r.model.provider}/${r.model.id}@${ak.plan()[0]?.id}`; },
    async fail(msg) {
      await h.before_agent_start({}, ctx);
      h.turn_end({ message: { role: 'assistant', stopReason: 'error', errorMessage: msg }, messageEntryId: 'x' }, ctx);
      return h.agent_before_settle({ outcome: 'error' }, ctx);
    },
  };
}
const S = [session(), session(), session()];
const snap = () => { const all = S.map(s => s.request()); assert.equal(new Set(all).size, 1, `sessions disagree: ${all}`); return all[0]; };

test('3 sessions share one route; 5xx/timeouts never switch account or model; quota moves all; recovery once', async () => {
  const top = `${DEFAULT_CHAIN[0]}@a1`;
  for (let i = 0; i < 20; i++) assert.equal(snap(), top);
  for (const [i, m] of ['Anthropic API error 529 overloaded', 'Request timed out', 'Anthropic API error 500', 'connection reset'].entries())
    assert.equal(await S[i % 3].fail(m), undefined), assert.equal(snap(), top);
  // a1 out of quota (stream cooled it) -> next Claude account, all sessions together
  ak.coolDown('a1', { 'retry-after': '3600' });
  const r = await S[1].fail('Anthropic API error 429: rate_limit_error');
  assert.equal(r.continue, true);
  assert.equal(snap(), `${DEFAULT_CHAIN[0]}@a2`);
  // a stale duplicate failure from another session (same old snapshot) must not move twice
  for (let i = 0; i < 10; i++) assert.equal(snap(), `${DEFAULT_CHAIN[0]}@a2`);
  ak.coolDown('a2', { 'retry-after': '3600' });
  await S[2].fail('429 usage limit');
  assert.ok(snap().startsWith(DEFAULT_CHAIN[1]));
  await S[0].fail('429 quota exceeded');
  assert.ok(snap().startsWith(DEFAULT_CHAIN[2]));
  const route = readRoute();
  assert.equal(route.model, DEFAULT_CHAIN[2].split('/')[1]); assert.match(route.reason, /quota/);
  // a1 has quota again (fresh usage reading) -> all back to Opus@a1, once
  ak.recordUsage('a1', { left: 80, coolUntil: undefined });
  assert.equal(snap(), top);
  const back = readRoute(); assert.match(back.reason, /recover/);
  for (let i = 0; i < 10; i++) assert.equal(snap(), top);
  assert.equal(readRoute().since, back.since, 'route written once on recovery');
  assert.ok(!('preferClaudeGeneration' in JSON.parse(readFileSync(join(home, 'route.json'), 'utf8'))));
});
