import { AllProvidersFailedError, BudgetExceededError, GuardRejectedError, ProviderError, RouterError } from './errors.mjs';
import { BudgetGuard } from './budget.mjs';
import { MemoryCache, cacheKey } from './cache.mjs';
import { estimateCostUsd, estimateTokens, messagesChars } from './cost.mjs';

/**
 * createRouter: tiered routing with fallback, response cache, budgets and guard hooks.
 *
 * @param {object} opts
 * @param {object} opts.config      parsed routes.json (providers/models/tiers/routes/limits)
 * @param {Record<string, object>} opts.providers  provider instances by id (see providers/index.mjs)
 * @param {object} [opts.cache]     { get, set }; default in-memory
 * @param {BudgetGuard} [opts.budget]
 * @param {Array<Function>} [opts.hooks]  guard hooks, run in order before anything else
 * @param {Function} [opts.logger]  receives metadata-only events (never message content)
 */
export function createRouter({ config, providers, cache = new MemoryCache(), budget, hooks = [], logger = () => {}, now = () => Date.now() }) {
  const guard = budget || new BudgetGuard(config.limits || {}, { now });
  const cooldown = new Map(); // provider id -> until ms

  const log = (event) => { try { logger({ at: now(), ...event }); } catch { /* logging never breaks a call */ } };

  function routeConfig(name) {
    const r = config.routes?.[name] || config.routes?.default;
    if (!r) throw new RouterError(`unknown route '${name}' and no default route`, 'bad_config');
    return r;
  }

  function chainFor(tierName) {
    const tier = config.tiers?.[tierName];
    if (!tier) throw new RouterError(`unknown tier '${tierName}'`, 'bad_config');
    return tier.chain.map((id) => {
      const m = config.models?.[id];
      if (!m) throw new RouterError(`tier '${tierName}' lists unknown model '${id}'`, 'bad_config');
      return { id, ...m };
    });
  }

  function coolDown(providerId, err) {
    let ms = 30_000;
    if (err.status === 401 || err.status === 403) ms = 600_000;
    else if (err.status === 429) ms = 60_000;
    cooldown.set(providerId, now() + ms);
  }

  async function runValidate(validate, result) {
    if (!validate) return { ok: true };
    try {
      const v = await validate(result);
      if (v === true || v === undefined) return { ok: true };
      if (v === false) return { ok: false, reason: 'validation_failed' };
      return { ok: !!v.ok, reason: v.reason || 'validation_failed' };
    } catch {
      return { ok: false, reason: 'validator_threw' };
    }
  }

  async function tryTier(tierName, ctx, state) {
    for (const model of chainFor(tierName)) {
      // maxAttempts is per tier, so a dead free chain can never block escalation.
      if (state.attempts.filter((a) => a.tier === tierName && a.status !== 'skipped').length >= ctx.route.maxAttempts) return null;
      const base = { tier: tierName, model: model.id, provider: model.provider };
      const provider = providers[model.provider];
      if (model.enabled === false) { state.attempts.push({ ...base, status: 'skipped', reason: 'disabled' }); continue; }
      if (!provider || !provider.available()) { state.attempts.push({ ...base, status: 'skipped', reason: 'unavailable' }); continue; }
      if ((cooldown.get(model.provider) || 0) > now()) { state.attempts.push({ ...base, status: 'skipped', reason: 'cooldown' }); continue; }

      const worstUsd = estimateCostUsd(model.pricing, { inputTokens: estimateTokens(ctx.promptText), outputTokens: ctx.maxTokens });
      const reservation = guard.reserve(
        { app: ctx.app, user: ctx.user },
        { usd: worstUsd, tokens: estimateTokens(ctx.promptText) + ctx.maxTokens },
      ); // throws BudgetExceededError

      let result;
      try {
        result = await provider.chat({
          model: model.model, messages: ctx.messages, maxTokens: ctx.maxTokens,
          temperature: ctx.temperature, json: ctx.json, signal: ctx.signal,
        });
      } catch (err) {
        guard.release(reservation);
        const e = err instanceof ProviderError ? err : new ProviderError('provider call failed', { provider: model.provider, cause: err });
        coolDown(model.provider, e);
        state.attempts.push({ ...base, status: 'error', httpStatus: e.status, retryable: e.retryable });
        log({ type: 'attempt', route: ctx.routeName, ...base, status: 'error', httpStatus: e.status });
        continue;
      }

      const usage = result.usage || {};
      const costUsd = estimateCostUsd(model.pricing, usage);
      const listCostUsd = estimateCostUsd(model.listPricing || model.pricing, usage);
      guard.commit(reservation, { usd: costUsd, tokens: (usage.inputTokens || 0) + (usage.outputTokens || 0) });

      const out = {
        text: result.text, usage, model: model.id, providerModel: result.model, provider: model.provider,
        tier: tierName, costUsd, listCostUsd, latencyMs: result.latencyMs, cached: false, route: ctx.routeName,
      };
      const v = await runValidate(ctx.validate, out);
      state.attempts.push({ ...base, status: v.ok ? 'ok' : 'invalid', reason: v.ok ? undefined : v.reason, latencyMs: result.latencyMs });
      log({ type: 'attempt', route: ctx.routeName, ...base, status: v.ok ? 'ok' : 'invalid', latencyMs: result.latencyMs, costUsd });
      state.spentUsd += costUsd; state.spentListUsd += listCostUsd; state.latencyMs += result.latencyMs;
      if (v.ok) return { ...out, valid: true };
      state.lastInvalid = { ...out, valid: false };
    }
    return null;
  }

  return {
    guard,
    cache,
    /**
     * @param {object} req
     * @param {string} [req.route]  route name from config.routes
     * @param {Array<{role:string, content:string}>} req.messages  put the stable prefix (instructions) first so provider prompt caching can hit
     * @param {string} [req.app] @param {string} [req.user] @param {string} [req.ip] @param {string} [req.turnstileToken]
     * @param {boolean} [req.paid]    start at the route's paidTier
     * @param {string} [req.tier]     force a starting tier (used by the shadow wrapper and evals)
     * @param {boolean} [req.json]    ask for JSON output
     * @param {Function} [req.validate] (result) => boolean | {ok, reason}; a failure moves on to the next model, then escalates
     * @param {boolean} [req.noCache]
     */
    async complete(req) {
      const routeName = req.route || 'default';
      const route = routeConfig(routeName);
      const messages = req.messages;
      if (!Array.isArray(messages) || messages.length === 0) throw new RouterError('messages are required', 'bad_request');

      for (const hook of hooks) await hook({ ...req, route: routeName }); // may throw GuardRejectedError

      const startTier = req.tier || (req.paid ? route.paidTier || route.tier : route.tier);
      const maxTokens = guard.clampMaxTokens(req.maxTokens ?? route.maxTokens ?? 1000);
      const temperature = req.temperature ?? route.temperature ?? 0.7;
      const ctx = {
        routeName, route: { maxAttempts: 4, ...route }, app: req.app, user: req.user, messages, maxTokens, temperature,
        json: !!req.json, validate: req.validate, signal: req.signal,
        promptText: messages.map((m) => m.content).join('\n'),
      };

      const key = cacheKey({ route: `${routeName}|${startTier}`, messages, maxTokens, temperature, json: ctx.json });
      if (!req.noCache) {
        const hit = await cache.get(key);
        if (hit) {
          log({ type: 'cache_hit', route: routeName });
          return { ...hit, cached: true, costUsd: 0, listCostUsd: 0, latencyMs: 0, attempts: [], escalated: false };
        }
      }

      const state = { attempts: [], spentUsd: 0, spentListUsd: 0, latencyMs: 0, lastInvalid: null };
      const tiers = [startTier];
      if (route.escalateTo && route.escalateTo !== startTier) tiers.push(route.escalateTo);

      let result = null;
      let escalationBlocked = null;
      for (let i = 0; i < tiers.length && !result; i++) {
        try {
          result = await tryTier(tiers[i], ctx, state);
        } catch (err) {
          // Out of budget when trying to escalate: keep what we already have rather than failing the request.
          if (err instanceof BudgetExceededError && i > 0 && state.lastInvalid) { escalationBlocked = err.message; break; }
          throw err;
        }
      }

      const final = result || state.lastInvalid;
      if (!final) throw new AllProvidersFailedError('no model in the chain produced a result', state.attempts);

      const out = {
        ...final,
        // Totals across every attempt for this request (what the request really cost).
        costUsd: state.spentUsd, listCostUsd: state.spentListUsd, latencyMs: state.latencyMs,
        attempts: state.attempts, escalated: final.tier !== startTier, startTier,
        ...(escalationBlocked ? { escalationBlocked } : {}),
      };
      if (out.valid && !req.noCache) await cache.set(key, { ...out }, route.cacheTtlMs ?? 3600_000);
      return out;
    },
  };
}

export { BudgetExceededError, GuardRejectedError };
