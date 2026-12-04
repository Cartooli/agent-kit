import { createOpenAICompatProvider } from './openai-compat.mjs';

/**
 * Provider presets. All are OpenAI-compatible /chat/completions endpoints. Keys are read by env var NAME.
 * Base URLs and model ids are best-known values and must be re-verified before relying on them (see routes.json `_note`).
 */
export const PROVIDER_PRESETS = {
  'workers-ai': {
    baseUrl: 'https://api.cloudflare.com/client/v4/accounts/${AI_ROUTER_CF_ACCOUNT_ID}/ai/v1',
    keyEnv: 'AI_ROUTER_CF_API_TOKEN',
    requiredEnv: ['AI_ROUTER_CF_ACCOUNT_ID'],
  },
  openrouter: {
    baseUrl: 'https://openrouter.ai/api/v1',
    keyEnv: 'AI_ROUTER_OPENROUTER_API_KEY',
    headers: { 'X-Title': 'ai-router-pilot' },
  },
  groq: {
    baseUrl: 'https://api.groq.com/openai/v1',
    keyEnv: 'AI_ROUTER_GROQ_API_KEY',
  },
  gemini: {
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    keyEnv: 'AI_ROUTER_GEMINI_API_KEY',
  },
  // Bedrock through its OpenAI-compatible endpoint. Off until the owner refreshes AWS access and the URL is verified.
  bedrock: {
    baseUrl: '${AI_ROUTER_BEDROCK_BASE_URL}',
    keyEnv: 'AI_ROUTER_BEDROCK_API_KEY',
    requiredEnv: ['AI_ROUTER_BEDROCK_BASE_URL'],
  },
  // The frontier tier. Defaults to Anthropic's OpenAI-compatible endpoint; point AI_ROUTER_FRONTIER_BASE_URL elsewhere to change it.
  frontier: {
    baseUrl: '${AI_ROUTER_FRONTIER_BASE_URL:-https://api.anthropic.com/v1}',
    keyEnv: 'AI_ROUTER_FRONTIER_API_KEY',
  },
};

/**
 * Build provider instances from the `providers` section of the route config.
 * Each entry may name a `preset` and override any field, or be fully custom.
 */
export function buildProviders(providersConfig, deps = {}) {
  const out = {};
  for (const [id, cfg] of Object.entries(providersConfig || {})) {
    const merged = { ...(PROVIDER_PRESETS[cfg.preset || id] || {}), ...cfg, id };
    out[id] = createOpenAICompatProvider(merged, deps);
  }
  return out;
}

export { createOpenAICompatProvider };
