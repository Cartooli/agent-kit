import { BudgetExceededError } from './errors.mjs';

/**
 * Budget guard. Limits are per UTC day and optional at each level:
 *   { perApp: { usd, tokens }, perUser: { usd, tokens }, global: { usd, tokens }, maxTokensPerCall }
 * `reserve` runs BEFORE a call with a worst-case estimate and throws BudgetExceededError if it would cross a limit.
 * `commit` replaces the reservation with the actual spend. `release` drops it (call failed or served from cache).
 * Spend is counted at estimated list cost of the model actually used; free-tier calls count tokens, not dollars.
 */
export class BudgetGuard {
  constructor(limits = {}, { now = () => Date.now() } = {}) {
    this.limits = limits;
    this.now = now;
    this.days = new Map(); // dayKey -> Map(scopeKey -> {usd, tokens})
  }

  _day() {
    const d = new Date(this.now()).toISOString().slice(0, 10);
    if (!this.days.has(d)) {
      this.days.clear(); // keep only today
      this.days.set(d, new Map());
    }
    return this.days.get(d);
  }

  _slot(scope) {
    const day = this._day();
    if (!day.has(scope)) day.set(scope, { usd: 0, tokens: 0 });
    return day.get(scope);
  }

  _scopes({ app, user }) {
    const s = [['global', 'global', this.limits.global]];
    if (app) s.push([`app:${app}`, 'app', this.limits.perApp]);
    if (user) s.push([`user:${app || '-'}:${user}`, 'user', this.limits.perUser]);
    return s;
  }

  /** Clamp a requested max_tokens to the per-call cap. */
  clampMaxTokens(maxTokens) {
    const cap = this.limits.maxTokensPerCall;
    return cap && maxTokens > cap ? cap : maxTokens;
  }

  reserve(who, { usd = 0, tokens = 0 }) {
    const scopes = this._scopes(who);
    for (const [key, level, lim] of scopes) {
      if (!lim) continue;
      const slot = this._slot(key);
      if (lim.usd != null && slot.usd + usd > lim.usd) {
        throw new BudgetExceededError(`${level} daily USD budget would be exceeded`, { level, limit: lim.usd, spent: slot.usd });
      }
      if (lim.tokens != null && slot.tokens + tokens > lim.tokens) {
        throw new BudgetExceededError(`${level} daily token budget would be exceeded`, { level, limit: lim.tokens, spent: slot.tokens });
      }
    }
    for (const [key] of scopes) { const s = this._slot(key); s.usd += usd; s.tokens += tokens; }
    return { who, usd, tokens, day: new Date(this.now()).toISOString().slice(0, 10) };
  }

  commit(reservation, actual) {
    this._adjust(reservation, -reservation.usd, -reservation.tokens);
    this._adjust(reservation, actual.usd || 0, actual.tokens || 0);
  }

  release(reservation) {
    this._adjust(reservation, -reservation.usd, -reservation.tokens);
  }

  _adjust(reservation, usd, tokens) {
    if (reservation.day !== new Date(this.now()).toISOString().slice(0, 10)) return; // day rolled over; old counters are gone
    for (const [key] of this._scopes(reservation.who)) {
      const s = this._slot(key);
      s.usd = Math.max(0, s.usd + usd);
      s.tokens = Math.max(0, s.tokens + tokens);
    }
  }

  /** Read-only snapshot for logging and tests. */
  snapshot() {
    const out = {};
    for (const [k, v] of this._day()) out[k] = { ...v };
    return out;
  }
}
