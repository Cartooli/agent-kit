import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRouter, BudgetGuard, BudgetExceededError, AllProvidersFailedError, GuardRejectedError, ProviderError, MemoryCache, rateLimitHook } from '../src/index.mjs';
import { mockProvider, okText, testConfig, msgs } from './helpers.mjs';

const mk = (providers, extra = {}) => createRouter({ config: testConfig(), providers, ...extra });

test('free tier: first available enabled model answers; disabled model is skipped', async () => {
  const a = mockProvider('a', okText('from a'));
  const r = await mk({ a, b: mockProvider('b', okText('from b')), big: mockProvider('big', okText('big')) }).complete({ messages: msgs() });
  assert.equal(r.text, 'from a');
  assert.equal(r.tier, 'free');
  assert.equal(r.model, 'a-model');
  assert.equal(r.escalated, false);
  assert.deepEqual(r.attempts.map((x) => [x.model, x.status]), [['off-model', 'skipped'], ['a-model', 'ok']]);
  assert.equal(a.calls[0].model, 'a-1');
  assert.equal(a.calls[0].maxTokens, 500);
});

test('fallback: provider error moves to next model in the chain', async () => {
  const a = mockProvider('a', () => { throw new ProviderError('boom', { provider: 'a', status: 503 }); });
  const b = mockProvider('b', okText('from b'));
  const r = await mk({ a, b, big: mockProvider('big', okText('x')) }).complete({ messages: msgs() });
  assert.equal(r.text, 'from b');
  assert.equal(r.attempts.find((x) => x.model === 'a-model').status, 'error');
  assert.equal(r.attempts.find((x) => x.model === 'a-model').httpStatus, 503);
});

test('fallback: a failing provider is put on cooldown and skipped next time', async () => {
  let t = 1000;
  const a = mockProvider('a', () => { throw new ProviderError('rate', { provider: 'a', status: 429 }); });
  const b = mockProvider('b', okText('b'));
  const router = mk({ a, b, big: mockProvider('big', okText('x')) }, { now: () => t });
  await router.complete({ messages: msgs('one'), noCache: true });
  const r2 = await router.complete({ messages: msgs('two'), noCache: true });
  assert.equal(a.calls.length, 1);
  assert.equal(r2.attempts.find((x) => x.model === 'a-model').reason, 'cooldown');
  t += 120_000;
  await router.complete({ messages: msgs('three'), noCache: true });
  assert.equal(a.calls.length, 2);
});

test('unavailable provider (missing key) is skipped without a call', async () => {
  const a = mockProvider('a', okText('a'), { available: false });
  const b = mockProvider('b', okText('b'));
  const r = await mk({ a, b, big: mockProvider('big', okText('x')) }).complete({ messages: msgs() });
  assert.equal(a.calls.length, 0);
  assert.equal(r.text, 'b');
});

test('paid users start at the route paidTier', async () => {
  const a = mockProvider('a', okText('a'));
  const b = mockProvider('b', okText('b'));
  const r = await mk({ a, b, big: mockProvider('big', okText('x')) }).complete({ messages: msgs(), paid: true });
  assert.equal(r.tier, 'paid');
  assert.equal(a.calls.length, 0);
});

test('escalation: output failing validation goes to the next model, then to the frontier tier', async () => {
  const a = mockProvider('a', okText('bad'));
  const b = mockProvider('b', okText('bad'));
  const big = mockProvider('big', okText('good'));
  const r = await mk({ a, b, big }).complete({ messages: msgs(), validate: (res) => res.text === 'good' });
  assert.equal(r.text, 'good');
  assert.equal(r.tier, 'frontier');
  assert.equal(r.escalated, true);
  assert.equal(r.valid, true);
  assert.equal(a.calls.length + b.calls.length, 2);
  assert.ok(r.costUsd > 0);
});

test('escalation: whole free chain failing falls through to frontier', async () => {
  const fail = (id) => mockProvider(id, () => { throw new ProviderError('down', { provider: id, status: 500 }); });
  const r = await mk({ a: fail('a'), b: fail('b'), big: mockProvider('big', okText('rescued')) }).complete({ messages: msgs() });
  assert.equal(r.text, 'rescued');
  assert.equal(r.escalated, true);
});

test('every model failing throws AllProvidersFailedError with the attempts', async () => {
  const fail = (id) => mockProvider(id, () => { throw new ProviderError('down', { provider: id, status: 500 }); });
  await assert.rejects(
    mk({ a: fail('a'), b: fail('b'), big: fail('big') }).complete({ messages: msgs() }),
    (e) => e instanceof AllProvidersFailedError && e.attempts.length >= 3,
  );
});

test('all outputs invalid: returns the last output flagged valid:false instead of throwing', async () => {
  const r = await mk({ a: mockProvider('a', okText('x')), b: mockProvider('b', okText('x')), big: mockProvider('big', okText('x')) })
    .complete({ messages: msgs(), validate: () => ({ ok: false, reason: 'nope' }) });
  assert.equal(r.valid, false);
  assert.equal(r.text, 'x');
});

test('cache: second identical request is served from cache, costs nothing and makes no call', async () => {
  const a = mockProvider('a', okText('cached me'));
  const router = mk({ a, b: mockProvider('b', okText('b')), big: mockProvider('big', okText('x')) });
  const r1 = await router.complete({ messages: msgs() });
  const r2 = await router.complete({ messages: msgs() });
  assert.equal(r1.cached, false);
  assert.equal(r2.cached, true);
  assert.equal(r2.text, 'cached me');
  assert.equal(r2.costUsd, 0);
  assert.equal(a.calls.length, 1);
});

test('cache: invalid outputs are never cached; valid ones are; noCache bypasses', async () => {
  const a = mockProvider('a', okText('x'));
  const router = mk({ a, b: mockProvider('b', okText('x')), big: mockProvider('big', okText('x')) });
  await router.complete({ messages: msgs(), validate: () => false });
  assert.equal(router.cache.size, 0);
  assert.equal(a.calls.length, 1); // the invalid run tried a once, then b, then escalated
  await router.complete({ messages: msgs() });
  assert.equal(router.cache.size, 1);
  assert.equal(a.calls.length, 2);
  await router.complete({ messages: msgs(), noCache: true });
  assert.equal(a.calls.length, 3);
});

test('cache keys are per start tier', async () => {
  const a = mockProvider('a', okText('free'));
  const b = mockProvider('b', okText('paid'));
  const router = mk({ a, b, big: mockProvider('big', okText('x')) });
  assert.equal((await router.complete({ messages: msgs() })).text, 'free');
  assert.equal((await router.complete({ messages: msgs(), paid: true })).text, 'paid');
});

test('cache entries expire', async () => {
  let t = 0;
  const a = mockProvider('a', okText('x'));
  const router = mk({ a, b: mockProvider('b', okText('x')), big: mockProvider('big', okText('x')) }, { cache: new MemoryCache({ now: () => t }), now: () => t });
  await router.complete({ messages: msgs() });
  t += 5000; // route ttl is 1000ms
  await router.complete({ messages: msgs() });
  assert.equal(a.calls.length, 2);
});

test('budget: per-user token limit blocks before any provider call', async () => {
  const a = mockProvider('a', okText('x'));
  const router = mk({ a, b: mockProvider('b', okText('x')), big: mockProvider('big', okText('x')) }, { budget: new BudgetGuard({ perUser: { tokens: 100 } }) });
  await assert.rejects(router.complete({ messages: msgs(), user: 'u1', app: 'demo' }), BudgetExceededError);
  assert.equal(a.calls.length, 0);
});

test('budget: spend is recorded per app and user and reservations are released on failure', async () => {
  const budget = new BudgetGuard({});
  const fail = mockProvider('a', () => { throw new ProviderError('x', { provider: 'a', status: 500 }); });
  const router = mk({ a: fail, b: mockProvider('b', okText('x')), big: mockProvider('big', okText('x')) }, { budget });
  await router.complete({ messages: msgs(), user: 'u1', app: 'demo' });
  const snap = budget.snapshot();
  assert.equal(snap['app:demo'].tokens, 300); // 100 in + 200 out from the one successful call; failed call released
  assert.equal(snap['user:demo:u1'].tokens, 300);
});

test('budget: maxTokens is clamped to the per-call cap', async () => {
  const a = mockProvider('a', okText('x'));
  const router = mk({ a, b: mockProvider('b', okText('x')), big: mockProvider('big', okText('x')) }, { budget: new BudgetGuard({ maxTokensPerCall: 50 }) });
  await router.complete({ messages: msgs(), maxTokens: 9999 });
  assert.equal(a.calls[0].maxTokens, 50);
});

test('budget: if escalation is out of budget the earlier output is returned, flagged', async () => {
  const router = mk(
    { a: mockProvider('a', okText('meh')), b: mockProvider('b', okText('meh')), big: mockProvider('big', okText('great')) },
    { budget: new BudgetGuard({ global: { usd: 0.0001 } }) },
  );
  const r = await router.complete({ messages: msgs(), validate: (x) => x.text === 'great' });
  assert.equal(r.valid, false);
  assert.equal(r.text, 'meh');
  assert.match(r.escalationBlocked, /budget/);
});

test('guard hook rejection happens before any provider call', async () => {
  const a = mockProvider('a', okText('x'));
  const hook = async () => { throw new GuardRejectedError('no', { reason: 'test' }); };
  await assert.rejects(mk({ a, b: mockProvider('b', okText('x')), big: mockProvider('big', okText('x')) }, { hooks: [hook] }).complete({ messages: msgs() }), GuardRejectedError);
  assert.equal(a.calls.length, 0);
});

test('rate limit hook: allows up to the limit per key, then rejects, then recovers', async () => {
  let t = 0;
  const hook = rateLimitHook({ limit: 2, windowMs: 1000, now: () => t });
  await hook({ ip: '1.1.1.1' });
  await hook({ ip: '1.1.1.1' });
  await assert.rejects(hook({ ip: '1.1.1.1' }), GuardRejectedError);
  await hook({ ip: '2.2.2.2' });
  t += 1500;
  await hook({ ip: '1.1.1.1' });
});

test('logger gets metadata only, never message content, and a throwing logger is harmless', async () => {
  const events = [];
  const router = mk({ a: mockProvider('a', okText('secret answer')), b: mockProvider('b', okText('x')), big: mockProvider('big', okText('x')) }, { logger: (e) => events.push(e) });
  await router.complete({ messages: msgs('secret prompt') });
  assert.ok(events.length > 0);
  assert.ok(!JSON.stringify(events).includes('secret'));
  const router2 = mk({ a: mockProvider('a', okText('x')), b: mockProvider('b', okText('x')), big: mockProvider('big', okText('x')) }, { logger: () => { throw new Error('log down'); } });
  assert.equal((await router2.complete({ messages: msgs() })).text, 'x');
});

test('bad requests and bad config fail loudly', async () => {
  const router = mk({ a: mockProvider('a', okText('x')), b: mockProvider('b', okText('x')), big: mockProvider('big', okText('x')) });
  await assert.rejects(router.complete({ messages: [] }), /messages are required/);
  await assert.rejects(router.complete({ messages: msgs(), tier: 'nope' }), /unknown tier/);
});

test('maxAttempts is per tier: a fully failing free chain still escalates', async () => {
  const cfg = testConfig();
  cfg.routes.default.maxAttempts = 2;
  const fail = (id) => mockProvider(id, () => { throw new ProviderError('down', { provider: id, status: 500 }); });
  const router = createRouter({ config: cfg, providers: { a: fail('a'), b: fail('b'), big: mockProvider('big', okText('ok')) } });
  assert.equal((await router.complete({ messages: msgs() })).tier, 'frontier');
});
