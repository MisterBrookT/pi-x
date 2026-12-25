// @area models @speed commit
// brook 12-09 "two layers": the providers' account layer is one path, whether Auto or brook picked the model. These are the
// provider-side rules that the old per-request allowance (core/auto-dispatch.ts) used to carry, now checked on that path.
import "./phi-host.mjs";
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
process.env.PHI_HOME = mkdtempSync(join(tmpdir(), 'account-layer-'));
const { createPhiCodexStream } = await import('../../plugins/phi-codex/index.ts');
const { host } = await import('../../plugins/fast-mode/host.ts');
const { createPhiAnthropicStream } = await import('../../plugins/phi-anthropic/stream.ts');
const { readEvents } = await import('../../plugins/account/route-log.ts');
const { logClear } = await import('../../plugins/shared/phidb.ts');
const fresh = accounts => { logClear('route-event'); writeFileSync(join(process.env.PHI_HOME, 'config.json'), JSON.stringify({ accounts })); };
const logged = () => readEvents(process.env.PHI_HOME).map(e => [e.account, e.scope]);
const claude = { id: 'claude-fable-5-2', provider: 'phi-anthropic', api: 'anthropic-messages', baseUrl: 'https://example.invalid', maxTokens: 100, contextWindow: 200000, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } };
const ok = 'event: message_start\ndata: {"type":"message_start","message":{"id":"m","usage":{"input_tokens":1,"output_tokens":0}}}\n\nevent: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":1}}\n\n';
const sse = () => new Response(ok, { status: 200, headers: { 'content-type': 'text/event-stream' } });
const runClaude = async (fetch, session = 's') => { let last; for await (const e of createPhiAnthropicStream(host())(claude, { messages: [{ role: 'user', content: 't' }] }, { sessionId: session, apiKey: 'k', fetch })) last = e; return last; };

test('Claude: a limit moves to the next account, each account is tried once, and every failure is logged', async () => {
	fresh([{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }]);
	let calls = 0;
	const last = await runClaude(async () => { calls++; return new Response('limit', { status: 429, headers: { 'anthropic-ratelimit-unified-representative-claim': 'seven_day_opus' } }); });
	assert.equal(calls, 2); assert.equal(last.type, 'error');
	assert.deepEqual(logged(), [['a', 'model'], ['b', 'model']]);
});

test('Claude: 403 that is not a quota, and 5xx, never move to another account or log a failure', async () => {
	for (const res of [() => new Response('{"error":{"type":"permission_error","message":"no access"}}', { status: 403 }), () => new Response('overloaded', { status: 529 })]) {
		fresh([{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }]);
		let calls = 0;
		await runClaude(async () => { calls++; return res(); });
		assert.equal(calls, 1); assert.deepEqual(logged(), []);
	}
});

// 11-13: a fast-only rejection is not an account limit; the normal-speed retry goes to the same account.
test('Claude + fast mode: a fast-only 429 retries at normal speed on the same account and logs nothing', async () => {
	const { setFastModeEnabled, clearFastModeFallbacks } = await import('../../plugins/shared/fast-mode.ts');
	fresh([{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }]); setFastModeEnabled(true); clearFastModeFallbacks();
	try {
		const sent = [];
		const last = await runClaude(async (_u, o) => { const fast = !!JSON.parse(o.body).speed; sent.push(fast); return fast ? new Response('{"type":"error","error":{"type":"rate_limit_error","message":"fast mode rate limit"}}', { status: 429 }) : sse(); });
		assert.equal(last.type, 'done'); assert.deepEqual(sent, [true, false]); assert.deepEqual(logged(), []);
	} finally { setFastModeEnabled(false); clearFastModeFallbacks(); }
});

test('three empty Claude accounts stay out until a fresh reading after the real reset', async t => {
	const { isRetryableAssistantError } = await import('@earendil-works/pi-ai/compat');
	const { recordUsage } = await import('../../plugins/account/accounts.ts');
	const ids = ['one', 'two', 'three'];
	fresh(ids.map(id => ({ id, label: id })));
	const day = 24 * 3600_000, reset = Math.ceil((Date.now() + day) / 1000) * 1000;
	t.mock.timers.enable({ apis: ['Date'], now: reset - day });
	let calls = 0;
	const deny = async () => {
		calls++;
		return new Response('rate_limit_error', { status: 429, headers: { 'anthropic-ratelimit-unified-reset': String(reset / 1000) } });
	};
	const last = await runClaude(deny);
	assert.equal(calls, ids.length);
	assert.equal(isRetryableAssistantError(last.error), false);
	assert.match(last.error.errorMessage, /no Claude account ready/);
	for (const id of ids) recordUsage(id, { left: 0 });
	await runClaude(deny);
	t.mock.timers.tick(day - 1);
	recordUsage(ids[0], { left: 100 });
	await runClaude(deny);
	t.mock.timers.tick(1);
	await runClaude(deny);
	assert.equal(calls, ids.length);
	recordUsage(ids[0], { left: 100 });
	assert.equal((await runClaude(async () => sse())).type, 'done');
});

test('routing.account.prefer_first/prefer_last: Codex prefers crew, falls back to apple and leaves it on recovery', async () => {
	const { recordUsage } = await import('../../plugins/account/accounts.ts');
	const { accountOrder } = await import('../../plugins/account/route-log.ts');
	const ids = ['apple', 'other', 'crew'];
	writeFileSync(join(process.env.PHI_HOME, 'auth.json'), '{}');
	fresh(ids.map(id => ({ id, label: id, provider: 'codex', dir: process.env.PHI_HOME })));
	const { ROUTING_DEFAULTS } = await import('../../plugins/account/routing-spec.ts');
	writeFileSync(join(process.env.PHI_HOME, 'config.json'), JSON.stringify({ accounts: ids.map(id => ({ id, label: id, provider: 'codex', dir: process.env.PHI_HOME })),
		routing: { ...ROUTING_DEFAULTS, account: { ...ROUTING_DEFAULTS.account, prefer_first: ['crew'], prefer_last: ['apple'] } } }));
	const calls = [];
	const stream = createPhiCodexStream({ accounts: () => ids.map(acct), token: async h => h,
		inner: async function* (_m, _c, o) { calls.push(o.apiKey); yield { type: 'done', message: { role: 'assistant' } }; } });
	const run = async id => { for await (const _ of stream({ provider: 'phi-codex', id }, {}, { sessionId: 's' })) { /* drain */ } };
	const astra = 'gpt-6.3-astra';
	assert.deepEqual(accountOrder('phi-codex/' + astra, 'codex'), ['crew', 'other', 'apple']);
	recordUsage('other', { left: 0 });
	recordUsage('crew', { left: 0 });
	await run(astra);
	recordUsage('crew', { left: 1 });
	await run(astra);
	await run('another-model');
	assert.deepEqual(calls, ['/fake/apple', '/fake/crew', '/fake/crew']);
});

const error = { role: 'assistant', content: [], errorMessage: 'usage_limit_reached', stopReason: 'error' };
const acct = id => ({ id, dir: '/fake/' + id });
test('Codex: follows the account layer order and reports each answer; never rotates after visible output', async () => {
	const reports = [], seen = [];
	const stream = createPhiCodexStream({ accounts: () => ['a', 'b', 'c'].map(acct), order: () => ['b', 'a'], report: (_m, _f, _s, id, o) => reports.push([id, o.kind]), token: async h => h,
		inner: async function* (_m, _c, o) { seen.push(o.apiKey); yield { type: 'error', error }; } });
	for await (const _ of stream({ provider: 'phi-codex', id: 'test' }, { messages: [] }, {})) { /* drain */ }
	assert.deepEqual(seen, ['/fake/b', '/fake/a']); assert.deepEqual(reports, [['b', 'limit'], ['a', 'limit']]);
	seen.length = 0;
	const partial = createPhiCodexStream({ accounts: () => ['a', 'b'].map(acct), order: () => ['a', 'b'], report: () => {}, token: async h => h,
		inner: async function* (_m, _c, o) { seen.push(o.apiKey); yield { type: 'text_delta', delta: 'partial' }; yield { type: 'error', error }; } });
	for await (const _ of partial({ provider: 'phi-codex', id: 'test' }, { messages: [] }, {})) { /* drain */ }
	assert.deepEqual(seen, ['/fake/a']);
});

test('no prefer lists (the default): Codex accounts keep config order', async () => {
	const { accountOrder } = await import('../../plugins/account/route-log.ts');
	fresh(['c1', 'c2', 'c3'].map(id => ({ id, label: id, provider: 'codex', dir: process.env.PHI_HOME })));
	assert.deepEqual(accountOrder('phi-codex/gpt-6.3-astra', 'codex', 'fresh-session'), ['c1', 'c2', 'c3']);
});
