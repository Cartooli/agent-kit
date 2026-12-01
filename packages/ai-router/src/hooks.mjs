import { GuardRejectedError } from './errors.mjs';

/**
 * Guard hooks run before routing. A hook is `async (ctx) => void` and throws GuardRejectedError to refuse.
 * ctx = { app, user, ip, turnstileToken, route, messages }.
 */

/** In-memory sliding-window rate limit. Key defaults to ip, then user, then app. Use a shared store for multi-instance. */
export function rateLimitHook({ limit = 20, windowMs = 60_000, keyOf, now = () => Date.now() } = {}) {
  const hits = new Map();
  return async (ctx) => {
    const key = (keyOf ? keyOf(ctx) : ctx.ip || ctx.user || ctx.app) || 'anon';
    const t = now();
    const recent = (hits.get(key) || []).filter((x) => x > t - windowMs);
    if (recent.length >= limit) {
      hits.set(key, recent);
      throw new GuardRejectedError('rate limit exceeded', { reason: 'rate_limit', key, retryAfterMs: recent[0] + windowMs - t });
    }
    recent.push(t);
    hits.set(key, recent);
  };
}

/**
 * Cloudflare Turnstile verification. The secret is read by NAME from env at call time and never logged.
 * Pass `fetch` to mock. Fail-closed unless `failOpen` is set (use only for a canary on low-risk routes).
 */
export function turnstileHook({ secretEnv = 'TURNSTILE_SECRET_KEY', env = process.env, fetch: f = globalThis.fetch, failOpen = false } = {}) {
  return async (ctx) => {
    const secret = env[secretEnv];
    if (!secret) {
      if (failOpen) return;
      throw new GuardRejectedError('turnstile secret not configured', { reason: 'turnstile_unconfigured' });
    }
    if (!ctx.turnstileToken) throw new GuardRejectedError('missing turnstile token', { reason: 'turnstile_missing' });
    let ok = false;
    try {
      const body = new URLSearchParams({ secret, response: ctx.turnstileToken });
      if (ctx.ip) body.set('remoteip', ctx.ip);
      const res = await f('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', body });
      ok = res.ok && (await res.json()).success === true;
    } catch {
      if (failOpen) return;
      throw new GuardRejectedError('turnstile verification unavailable', { reason: 'turnstile_unavailable' });
    }
    if (!ok) throw new GuardRejectedError('turnstile verification failed', { reason: 'turnstile_failed' });
  };
}
