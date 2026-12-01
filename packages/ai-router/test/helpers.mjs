// Mock providers: no network, no spend.
export function mockProvider(id, handler, { available = true } = {}) {
  const calls = [];
  return {
    id,
    calls,
    available: () => (typeof available === 'function' ? available() : available),
    async chat(req) {
      calls.push(req);
      const r = await handler(req, calls.length);
      return { model: req.model, provider: id, latencyMs: 5, usage: { inputTokens: 100, outputTokens: 200, cachedInputTokens: 0 }, ...r };
    },
  };
}

export const okText = (text) => () => ({ text });

export const testConfig = () => ({
  providers: { a: {}, b: {}, big: {} },
  models: {
    'a-model': { provider: 'a', model: 'a-1', pricing: { input: 0, output: 0 }, listPricing: { input: 1, output: 2 } },
    'b-model': { provider: 'b', model: 'b-1', pricing: { input: 0, output: 0 }, listPricing: { input: 1, output: 2 } },
    'big-model': { provider: 'big', model: 'big-1', pricing: { input: 10, output: 30 }, listPricing: { input: 10, output: 30 } },
    'off-model': { provider: 'a', model: 'off', enabled: false, pricing: {} },
  },
  tiers: {
    free: { chain: ['off-model', 'a-model', 'b-model'] },
    paid: { chain: ['b-model'] },
    frontier: { chain: ['big-model'] },
  },
  routes: { default: { tier: 'free', paidTier: 'paid', escalateTo: 'frontier', maxTokens: 500, temperature: 0.5, cacheTtlMs: 1000, maxAttempts: 4 } },
  limits: {},
});

export const msgs = (t = 'hello') => [{ role: 'system', content: 'be brief' }, { role: 'user', content: t }];
