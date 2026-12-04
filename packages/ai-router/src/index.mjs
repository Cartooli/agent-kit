import { readFileSync } from 'node:fs';
import { createRouter } from './router.mjs';
import { buildProviders } from './providers/index.mjs';

export { createRouter } from './router.mjs';
export { BudgetGuard } from './budget.mjs';
export { MemoryCache, cacheKey } from './cache.mjs';
export { estimateCostUsd, estimateTokens } from './cost.mjs';
export { rateLimitHook, turnstileHook } from './hooks.mjs';
export { shadow, shadowRoute } from './shadow.mjs';
export { buildProviders, createOpenAICompatProvider, PROVIDER_PRESETS } from './providers/index.mjs';
export * from './errors.mjs';

/** Parsed default route config (routes.json). */
export function loadDefaultConfig() {
  return JSON.parse(readFileSync(new URL('./routes.json', import.meta.url), 'utf8'));
}

/** Router from a config object (default routes.json) with real OpenAI-compatible providers read from env. */
export function createDefaultRouter({ config = loadDefaultConfig(), env = process.env, fetch, ...rest } = {}) {
  const providers = buildProviders(config.providers, { env, ...(fetch ? { fetch } : {}) });
  return createRouter({ config, providers, ...rest });
}
