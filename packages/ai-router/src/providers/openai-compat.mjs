import { ProviderError } from '../errors.mjs';

/**
 * Provider adapter interface (what the router needs):
 *   {
 *     id: string,
 *     available(): boolean,                       // false when a required env var is missing; router skips it
 *     chat(req): Promise<ChatResult>              // req: { model, messages, maxTokens, temperature, json, signal }
 *   }
 * ChatResult: { text, usage: { inputTokens, outputTokens, cachedInputTokens }, model, provider, latencyMs }
 *
 * This file implements it once for every OpenAI-compatible /chat/completions endpoint.
 */

/** Expand ${NAME} or ${NAME:-default} in a string from env. Returns null if a var without a default is unset. */
export function expandEnv(template, env) {
  let missing = false;
  const out = String(template).replace(/\$\{([A-Z0-9_]+)(?::-([^}]*))?\}/g, (_, name, dflt) => {
    if (env[name]) return env[name];
    if (dflt !== undefined) return dflt;
    missing = true;
    return '';
  });
  return missing ? null : out;
}

/**
 * @param {object} cfg
 * @param {string} cfg.id
 * @param {string} cfg.baseUrl   e.g. "https://api.groq.com/openai/v1" (may use ${ENV_NAME})
 * @param {string} cfg.keyEnv    NAME of the env var holding the API key (never the key itself)
 * @param {string[]} [cfg.requiredEnv] extra env var names the baseUrl needs
 * @param {Record<string,string>} [cfg.headers] extra static headers (may use ${ENV_NAME})
 * @param {boolean} [cfg.jsonMode]   send response_format json_object when req.json is true (default true)
 * @param {number} [cfg.timeoutMs]
 * @param {typeof fetch} [deps.fetch]
 * @param {Record<string,string|undefined>} [deps.env]
 */
export function createOpenAICompatProvider(cfg, { fetch: f = globalThis.fetch, env = process.env, now = () => Date.now() } = {}) {
  const baseUrl = () => expandEnv(cfg.baseUrl, env);
  const key = () => (cfg.keyEnv ? env[cfg.keyEnv] : undefined);

  return {
    id: cfg.id,
    available() {
      return !!baseUrl() && !!key() && (cfg.requiredEnv || []).every((n) => !!env[n]);
    },
    async chat({ model, messages, maxTokens, temperature, json, signal }) {
      const url = baseUrl();
      const apiKey = key();
      if (!url || !apiKey) throw new ProviderError(`${cfg.id} is not configured`, { provider: cfg.id, retryable: false });

      const body = { model, messages, max_tokens: maxTokens, temperature };
      if (json && cfg.jsonMode !== false) body.response_format = { type: 'json_object' };

      const headers = { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` };
      for (const [k, v] of Object.entries(cfg.headers || {})) {
        const val = expandEnv(v, env);
        if (val) headers[k] = val;
      }

      const t0 = now();
      const timeout = AbortSignal.timeout(cfg.timeoutMs ?? 60_000);
      const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
      let res;
      try {
        res = await f(`${url.replace(/\/+$/, '')}/chat/completions`, { method: 'POST', headers, body: JSON.stringify(body), signal: combined });
      } catch (err) {
        throw new ProviderError(`${cfg.id} request failed: ${err.name || 'error'}`, { provider: cfg.id, retryable: true, cause: err });
      }
      if (!res.ok) {
        // Never echo the response body: it can contain request content.
        throw new ProviderError(`${cfg.id} returned HTTP ${res.status}`, {
          provider: cfg.id,
          status: res.status,
          retryable: res.status === 429 || res.status >= 500 || res.status === 408,
        });
      }
      let data;
      try { data = await res.json(); } catch (err) {
        throw new ProviderError(`${cfg.id} returned a non-JSON body`, { provider: cfg.id, status: res.status, cause: err });
      }
      const text = data?.choices?.[0]?.message?.content;
      if (typeof text !== 'string') {
        throw new ProviderError(`${cfg.id} returned no message content`, { provider: cfg.id, status: res.status });
      }
      const u = data.usage || {};
      return {
        text,
        usage: {
          inputTokens: u.prompt_tokens || 0,
          outputTokens: u.completion_tokens || 0,
          cachedInputTokens: u.prompt_tokens_details?.cached_tokens || 0,
        },
        model: data.model || model,
        provider: cfg.id,
        latencyMs: now() - t0,
      };
    },
  };
}
