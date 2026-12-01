// Error types. Every one carries a stable `code` so callers can branch without string matching.

export class RouterError extends Error {
  constructor(message, code, extra = {}) {
    super(message);
    this.name = 'RouterError';
    this.code = code;
    Object.assign(this, extra);
  }
}

/** A budget limit would be crossed. Thrown before any provider is called. */
export class BudgetExceededError extends RouterError {
  constructor(message, extra = {}) { super(message, 'budget_exceeded', extra); this.name = 'BudgetExceededError'; }
}

/** A guard hook (Turnstile, rate limit) refused the request. Thrown before any provider is called. */
export class GuardRejectedError extends RouterError {
  constructor(message, extra = {}) { super(message, 'guard_rejected', extra); this.name = 'GuardRejectedError'; }
}

/** One provider call failed. `status` is the HTTP status when there was one. */
export class ProviderError extends RouterError {
  constructor(message, { provider, status = null, retryable = true, cause } = {}) {
    super(message, 'provider_error', { provider, status, retryable });
    this.name = 'ProviderError';
    if (cause) this.cause = cause;
  }
}

/** Every model in the chain failed or was unavailable. `attempts` lists each try. */
export class AllProvidersFailedError extends RouterError {
  constructor(message, attempts) { super(message, 'all_providers_failed', { attempts }); this.name = 'AllProvidersFailedError'; }
}
