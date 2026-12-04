import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { BudgetGuard, BudgetExceededError, MemoryCache, cacheKey, estimateCostUsd, turnstileHook, GuardRejectedError, loadDefaultConfig, createDefaultRouter } from '../src/index.mjs';

test('estimateCostUsd: fresh, cached and output tokens are priced separately', () => {
  const c = estimateCostUsd({ input: 1, output: 3, cachedInput: 0.03 }, { inputTokens: 1_000_000, cachedInputTokens: 500_000, outputTokens: 1_000_000 });
  assert.ok(Math.abs(c - (0.5 + 0.015 + 3)) < 1e-9);
  assert.equal(estimateCostUsd(undefined, { inputTokens: 5 }), 0);
});

test('BudgetGuard: daily limits roll over at the UTC day boundary', () => {
  let t = Date.parse('2026-12-01T23:59:00Z');
  const g = new BudgetGuard({ perApp: { tokens: 100 } }, { now: () => t });
  g.reserve({ app: 'x' }, { tokens: 90 });
  assert.throws(() => g.reserve({ app: 'x' }, { tokens: 20 }), BudgetExceededError);
  t = Date.parse('2026-12-02T00:01:00Z');
  g.reserve({ app: 'x' }, { tokens: 90 });
});

test('BudgetGuard: users are scoped per app', () => {
  const g = new BudgetGuard({ perUser: { tokens: 100 } });
  g.reserve({ app: 'a', user: 'u' }, { tokens: 90 });
  g.reserve({ app: 'b', user: 'u' }, { tokens: 90 });
  assert.throws(() => g.reserve({ app: 'a', user: 'u' }, { tokens: 20 }), BudgetExceededError);
});

test('MemoryCache is bounded (LRU)', () => {
  const c = new MemoryCache({ maxEntries: 2 });
  c.set('a', 1); c.set('b', 2); c.get('a'); c.set('c', 3);
  assert.equal(c.get('b'), undefined);
  assert.equal(c.get('a'), 1);
});

test('cacheKey ignores app and user but not content or params', () => {
  const base = { route: 'r', messages: [{ role: 'user', content: 'x' }], maxTokens: 10, temperature: 0 };
  assert.equal(cacheKey(base), cacheKey({ ...base, app: 'a', user: 'u' }));
  assert.notEqual(cacheKey(base), cacheKey({ ...base, maxTokens: 11 }));
});

test('turnstile hook: valid, invalid, missing token, unconfigured, unavailable', async () => {
  const env = { TURNSTILE_SECRET_KEY: 's' };
  const f = (ok) => async () => ({ ok: true, json: async () => ({ success: ok }) });
  await turnstileHook({ env, fetch: f(true) })({ turnstileToken: 't' });
  await assert.rejects(turnstileHook({ env, fetch: f(false) })({ turnstileToken: 't' }), GuardRejectedError);
  await assert.rejects(turnstileHook({ env, fetch: f(true) })({}), /missing/);
  await assert.rejects(turnstileHook({ env: {}, fetch: f(true) })({ turnstileToken: 't' }), /not configured/);
  await assert.rejects(turnstileHook({ env, fetch: async () => { throw new Error('net'); } })({ turnstileToken: 't' }), /unavailable/);
  await turnstileHook({ env, fetch: async () => { throw new Error('net'); }, failOpen: true })({ turnstileToken: 't' });
});

test('default routes.json is internally consistent', () => {
  const cfg = loadDefaultConfig();
  for (const [tier, t] of Object.entries(cfg.tiers)) for (const m of t.chain) assert.ok(cfg.models[m], `${tier} -> ${m}`);
  for (const m of Object.values(cfg.models)) assert.ok(cfg.providers[m.provider] !== undefined, m.provider);
  for (const [name, r] of Object.entries(cfg.routes)) {
    assert.ok(cfg.tiers[r.tier], `${name}.tier`);
    if (r.paidTier) assert.ok(cfg.tiers[r.paidTier], `${name}.paidTier`);
    if (r.escalateTo) assert.ok(cfg.tiers[r.escalateTo], `${name}.escalateTo`);
  }
  assert.ok(Object.values(cfg.models).filter((m) => !m.verified).every((m) => m.verified === false));
});

test('createDefaultRouter with no keys set: every provider is unavailable (nothing can spend)', async () => {
  const router = createDefaultRouter({ env: {} });
  await assert.rejects(router.complete({ messages: [{ role: 'user', content: 'x' }] }), /no model in the chain/);
});

test('isolation: nothing outside packages/ai-router imports this package, and it imports nothing outside itself', () => {
  const root = new URL('../../../', import.meta.url).pathname;
  const walk = (d) => readdirSync(d).flatMap((n) => {
    if (n === '.git' || n === 'node_modules') return [];
    const p = join(d, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
  const inPkg = join(root, 'packages/ai-router');
  for (const f of walk(root).filter((x) => /\.(mjs|js|sh|json|yml|yaml|md)$/.test(x) && !x.startsWith(inPkg))) {
    if (/ai-router/.test(f)) continue; // this pilot's own workflow, doc and test runner
    assert.ok(!/ai-router/.test(readFileSync(f, 'utf8')), `${f} mentions ai-router`);
  }
  for (const f of walk(inPkg).filter((x) => /\.mjs$/.test(x))) {
    for (const m of readFileSync(f, 'utf8').matchAll(/from\s+'(\.[^']+)'/g)) {
      const target = join(f, '..', m[1]);
      assert.ok(target.startsWith(inPkg), `${f} imports outside the package: ${m[1]}`);
    }
  }
});
