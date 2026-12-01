// Cost math. Prices are USD per 1M tokens. Config prices are estimates until `verified` is true.

/**
 * @param {{input?:number, output?:number, cachedInput?:number}|undefined} pricing
 * @param {{inputTokens?:number, outputTokens?:number, cachedInputTokens?:number}} usage
 * inputTokens is the TOTAL prompt tokens (cached included); cached tokens are billed at the cached rate.
 */
export function estimateCostUsd(pricing, usage) {
  if (!pricing) return 0;
  const total = usage.inputTokens || 0;
  const cached = Math.min(usage.cachedInputTokens || 0, total);
  const fresh = total - cached;
  const cachedRate = pricing.cachedInput ?? pricing.input ?? 0;
  return (fresh * (pricing.input || 0) + cached * cachedRate + (usage.outputTokens || 0) * (pricing.output || 0)) / 1e6;
}

/** Rough token estimate for budget reservation only (4 chars per token, rounded up). */
export function estimateTokens(text) {
  return Math.ceil(String(text || '').length / 4);
}

export function messagesChars(messages) {
  return messages.reduce((n, m) => n + String(m.content || '').length, 0);
}
