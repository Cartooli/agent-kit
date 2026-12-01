// Paid model calls for live runs. Fails closed: no key or no budget, no call.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { EVALS_DIR } from './workspace.mjs';

export const CONFIG = JSON.parse(readFileSync(join(EVALS_DIR, 'config.json'), 'utf8'));

export function resolveModel(alias) {
  const m = CONFIG.models[alias];
  if (!m) throw new Error(`unknown model alias '${alias}' (known: ${Object.keys(CONFIG.models).join(', ')})`);
  return { alias, ...m };
}

export function costUsd(model, usage) {
  const input = (usage.input_tokens || 0) + (usage.cache_creation_input_tokens || 0) + (usage.cache_read_input_tokens || 0);
  return (input * model.input_per_mtok + (usage.output_tokens || 0) * model.output_per_mtok) / 1e6;
}

export class Budget {
  constructor(limitUsd) {
    const cap = CONFIG.hard_budget_cap_usd;
    if (!Number.isFinite(limitUsd) || limitUsd <= 0) throw new Error('a positive budget is required for a live run (--budget or EVAL_BUDGET_USD)');
    if (limitUsd > cap) throw new Error(`budget $${limitUsd} is over the hard cap of $${cap}; raising it needs the owner's word`);
    this.limit = limitUsd;
    this.spent = 0;
  }
  // Worst case for one call: a conservative 3 chars per input token, all of max_tokens out.
  reserve(model, promptChars, maxTokens) {
    const worst = ((promptChars / 3) * model.input_per_mtok + maxTokens * model.output_per_mtok) / 1e6;
    if (this.spent + worst > this.limit) {
      throw new BudgetExceeded(`next call could cost up to $${worst.toFixed(3)}; spent $${this.spent.toFixed(3)} of $${this.limit}`);
    }
  }
  record(usd) { this.spent += usd; }
}

export class BudgetExceeded extends Error {}

export function requireKey() {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key || !key.trim()) throw new Error('ANTHROPIC_API_KEY is not set; live runs refuse to start without it');
  return key.trim();
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// One Messages API call. Returns { text, usage, stop_reason, ms }.
export async function callModel({ key, model, system, user, budget }) {
  const maxTokens = CONFIG.max_tokens;
  budget.reserve(model, system.length + user.length, maxTokens);
  const body = {
    model: model.id,
    max_tokens: maxTokens,
    system,
    messages: [{ role: 'user', content: user }],
    output_config: { effort: CONFIG.effort },
  };
  const started = Date.now();
  let lastErr;
  for (let attempt = 0; attempt < 3; attempt++) {
    let res;
    try {
      res = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': CONFIG.anthropic_version },
        body: JSON.stringify(body),
      });
    } catch (e) {
      lastErr = e; await sleep(2000 * (attempt + 1)); continue;
    }
    if (res.status === 429 || res.status >= 500) {
      lastErr = new Error(`HTTP ${res.status}`);
      await sleep(Number(res.headers.get('retry-after') || 0) * 1000 || 2000 * (attempt + 1));
      continue;
    }
    const json = await res.json();
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${json?.error?.message || 'request failed'}`);
    const usage = json.usage || {};
    const usd = costUsd(model, usage);
    budget.record(usd);
    const text = (json.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n');
    return { text, usage, usd, stop_reason: json.stop_reason, ms: Date.now() - started };
  }
  throw lastErr || new Error('request failed');
}
