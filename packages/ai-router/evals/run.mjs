#!/usr/bin/env node
// Offline parallel eval: frozen synthetic inputs -> baseline vs router variants -> dated results file.
// Touches no production traffic. Live runs need provider keys in env (names in README); without them variants skip.
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { execSync } from 'node:child_process';
import { createRouter, BudgetGuard, MemoryCache, buildProviders, estimateCostUsd, estimateTokens, loadDefaultConfig, BudgetExceededError } from '../src/index.mjs';
import { loadInputs, renderPrompt, promptVersion } from './lib/lesson.mjs';
import { scoreLesson } from './lib/checks.mjs';
import { judgeMessages, parseJudge } from './lib/judge.mjs';
import { mockProviders } from './lib/mock.mjs';
import { composite, isAccepted, summarize } from './lib/stats.mjs';

const HARD_BUDGET_CAP_USD = 5;
const HERE = new URL('.', import.meta.url).pathname;

export function parseArgs(argv) {
  const a = { mock: false, judge: 'frontier-small', noJudge: false, keepOutput: false, limit: null, variants: null, out: join(HERE, 'results'), date: null, delayMs: null, budgetUsd: null, failProviders: [] };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    const v = () => argv[++i];
    if (k === '--mock') a.mock = true;
    else if (k === '--no-judge') a.noJudge = true;
    else if (k === '--keep-output') a.keepOutput = true;
    else if (k === '--judge') a.judge = v();
    else if (k === '--limit') a.limit = Number(v());
    else if (k === '--variants') a.variants = v().split(',');
    else if (k === '--out') a.out = v();
    else if (k === '--date') a.date = v();
    else if (k === '--delay-ms') a.delayMs = Number(v());
    else if (k === '--budget-usd') a.budgetUsd = Number(v());
    else if (k === '--mock-fail') a.failProviders = v().split(',');
    else throw new Error(`unknown argument ${k}`);
  }
  return a;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const csvCell = (x) => (x == null ? '' : /[",\n]/.test(String(x)) ? `"${String(x).replace(/"/g, '""')}"` : String(x));

export async function run(args, { log = console.log } = {}) {
  const config = loadDefaultConfig();
  const spec = JSON.parse(readFileSync(join(HERE, 'variants.json'), 'utf8'));
  const date = args.date || new Date().toISOString().slice(0, 10);
  const budgetUsd = args.budgetUsd ?? Number(process.env.AI_ROUTER_EVAL_BUDGET_USD || 1);
  if (!Number.isFinite(budgetUsd) || budgetUsd <= 0) throw new Error('budget must be a positive number');
  if (budgetUsd > HARD_BUDGET_CAP_USD) throw new Error(`budget $${budgetUsd} is over the hard cap of $${HARD_BUDGET_CAP_USD}; raising it needs the owner's word`);
  const delayMs = args.delayMs ?? (args.mock ? 0 : 2000);

  let inputs = loadInputs();
  if (args.limit) inputs = inputs.slice(0, args.limit);
  const wanted = args.variants ? spec.variants.filter((v) => args.variants.includes(v.id)) : spec.variants;
  if (!wanted.length) throw new Error('no variants selected');

  // Eval-only routes: defined here, never written back to routes.json.
  const cfg = structuredClone(config);
  for (const v of wanted.filter((x) => x.kind === 'router')) {
    cfg.routes[`eval:${v.id}`] = { tier: v.tier, escalateTo: v.escalateTo || undefined, maxTokens: 6000, temperature: 0.7, maxAttempts: 4 };
  }

  const providers = args.mock
    ? mockProviders(Object.keys(cfg.providers), { failProviders: args.failProviders })
    : buildProviders(cfg.providers);
  const guard = new BudgetGuard({ global: { usd: budgetUsd }, maxTokensPerCall: 8000 });
  const router = createRouter({ config: cfg, providers, budget: guard, cache: new MemoryCache() });

  const judgeModel = cfg.models[args.judge];
  if (!args.noJudge && !judgeModel) throw new Error(`unknown judge model '${args.judge}'`);
  const judgeProvider = judgeModel && providers[judgeModel.provider];
  const judgeOn = !args.noJudge && !!judgeProvider?.available();

  const skipped = {};
  const runnable = wanted.filter((v) => {
    if (v.kind === 'direct') {
      const m = cfg.models[v.model];
      const ok = m && providers[m.provider]?.available();
      if (!ok) skipped[v.id] = `provider for ${v.model} is not configured`;
      return ok;
    }
    const chain = cfg.tiers[v.tier].chain.map((id) => cfg.models[id]).filter((m) => m.enabled !== false && providers[m.provider]?.available());
    if (!chain.length) skipped[v.id] = `no configured provider in tier '${v.tier}'`;
    return chain.length > 0;
  });
  for (const [id, why] of Object.entries(skipped)) log(`skip ${id}: ${why}`);
  if (!runnable.length) {
    log('nothing to run: no provider keys configured. Skipping cleanly.');
    return { skipped, rows: [], file: null };
  }
  if (!judgeOn && !args.noJudge) log('judge provider not configured: objective checks only');

  const rows = [];
  const outputs = [];

  async function judgeOne(item, text) {
    if (!judgeOn) return { judge: null, judge_cost_usd: 0 };
    const messages = judgeMessages(item, text);
    const worst = estimateCostUsd(judgeModel.pricing, { inputTokens: estimateTokens(messages.map((m) => m.content).join('')), outputTokens: 400 });
    let res;
    const resv = guard.reserve({ app: 'judge' }, { usd: worst, tokens: 0 });
    try {
      res = await judgeProvider.chat({ model: judgeModel.model, messages, maxTokens: 400, temperature: 0, json: true });
    } catch { guard.release(resv); return { judge: null, judge_cost_usd: 0 }; }
    const cost = estimateCostUsd(judgeModel.pricing, res.usage);
    guard.commit(resv, { usd: cost, tokens: 0 });
    const parsed = parseJudge(res.text);
    return { judge: parsed ? parsed.score : null, judge_cost_usd: cost };
  }

  async function runVariant(v) {
    for (const item of inputs) {
      const prompt = renderPrompt(v.prompt, item.input);
      const messages = [{ role: 'user', content: prompt }];
      const row = { date, variant: v.id, input_id: item.id, prompt: `${v.prompt}@${promptVersion(v.prompt)}`, ok: false, valid: false, objective: 0, failed: '', judge: null, composite: 0, accepted: false,
        provider: null, model: null, tier: null, escalated: false, attempts: 0, fallbacks: 0, latency_ms: null, tokens_in: null, tokens_out: null, cost_usd: 0, list_cost_usd: 0, judge_cost_usd: 0, output_chars: null, error: null };
      let text = null;
      try {
        if (v.kind === 'direct') {
          const m = cfg.models[v.model];
          const worst = estimateCostUsd(m.pricing, { inputTokens: estimateTokens(prompt), outputTokens: 6000 });
          const resv = guard.reserve({ app: `variant:${v.id}` }, { usd: worst, tokens: 0 });
          let res;
          try { res = await providers[m.provider].chat({ model: m.model, messages, maxTokens: 6000, temperature: 0.7, json: false }); } catch (e) { guard.release(resv); throw e; }
          const cost = estimateCostUsd(m.pricing, res.usage);
          guard.commit(resv, { usd: cost, tokens: 0 });
          Object.assign(row, { provider: m.provider, model: v.model, tier: 'direct', attempts: 1, latency_ms: res.latencyMs, tokens_in: res.usage.inputTokens, tokens_out: res.usage.outputTokens, cost_usd: cost, list_cost_usd: estimateCostUsd(m.listPricing || m.pricing, res.usage) });
          text = res.text;
        } else {
          const validate = (r) => { const s = scoreLesson(item, r.text); return { ok: s.valid && s.objective >= 0.85, reason: s.failed.join(',') || 'low_score' }; };
          const res = await router.complete({ route: `eval:${v.id}`, messages, app: `variant:${v.id}`, noCache: true, validate });
          const live = res.attempts.filter((a) => a.status !== 'skipped');
          Object.assign(row, { provider: res.provider, model: res.model, tier: res.tier, escalated: res.escalated, attempts: live.length, fallbacks: live.filter((a) => a.status === 'error').length,
            latency_ms: res.latencyMs, tokens_in: res.usage.inputTokens, tokens_out: res.usage.outputTokens, cost_usd: res.costUsd, list_cost_usd: res.listCostUsd });
          text = res.text;
        }
        row.ok = true;
      } catch (e) {
        row.error = e instanceof BudgetExceededError ? 'budget_exhausted' : `${e.name}${e.code ? `:${e.code}` : ''}`;
        if (e.attempts) { const live = e.attempts.filter((a) => a.status !== 'skipped'); row.attempts = live.length; row.fallbacks = live.filter((a) => a.status === 'error').length; }
        rows.push(row);
        if (e instanceof BudgetExceededError) { log(`${v.id}: budget exhausted, stopping this variant`); return; }
        if (delayMs) await sleep(delayMs);
        continue;
      }

      const score = scoreLesson(item, text);
      Object.assign(row, { valid: score.valid, objective: score.objective, failed: score.failed.join('|'), output_chars: text.length });
      if (score.valid) {
        const j = await judgeOne(item, text);
        row.judge = j.judge; row.judge_cost_usd = Number(j.judge_cost_usd.toFixed(6));
      }
      for (const k of ['cost_usd', 'list_cost_usd']) row[k] = Number(row[k].toFixed(8));
      row.composite = composite(row.objective, row.judge);
      row.accepted = isAccepted(row);
      rows.push(row);
      if (args.keepOutput) outputs.push({ variant: v.id, input_id: item.id, text });
      if (delayMs) await sleep(delayMs);
    }
  }

  // Variants run in parallel with each other; inputs within a variant run one at a time (free-tier rate limits).
  await Promise.all(runnable.map((v) => runVariant(v)));

  const summary = {};
  for (const v of runnable) summary[v.id] = summarize(rows.filter((r) => r.variant === v.id));

  let sha = null;
  try { sha = execSync('git rev-parse --short HEAD', { cwd: HERE, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(); } catch { /* not a git checkout */ }
  const meta = {
    date, startedAt: new Date().toISOString(), canary: 'ai-ed-tools-lesson', inputs: inputs.length, mock: !!args.mock, gitSha: sha,
    judge: judgeOn ? args.judge : null, budgetUsd, spentUsd: Number((guard.snapshot().global?.usd ?? 0).toFixed(6)),
    skipped, baseline: spec.baseline, gate: spec.gate, node: process.version,
  };

  mkdirSync(args.out, { recursive: true });
  let stem = join(args.out, date);
  for (let n = 2; existsSync(`${stem}.json`); n++) stem = join(args.out, `${date}-${n}`);
  const columns = Object.keys(rows[0] || {});
  writeFileSync(`${stem}.json`, JSON.stringify({ meta, summary, rows }, null, 2) + '\n');
  writeFileSync(`${stem}.csv`, [columns.join(','), ...rows.map((r) => columns.map((c) => csvCell(r[c])).join(','))].join('\n') + '\n');
  if (args.keepOutput) writeFileSync(`${stem}.outputs.jsonl`, outputs.map((o) => JSON.stringify(o)).join('\n') + '\n');
  log(`wrote ${stem}.json (${rows.length} rows)`);
  for (const [id, s] of Object.entries(summary)) log(`${id.padEnd(22)} accepted ${s.accepted_rate}  objective ${s.objective_mean}  judge ${s.judge_mean}  p50 ${s.latency_p50_ms}ms  cost/call $${s.cost_per_call_usd}  list/call $${s.list_cost_per_call_usd}  escalated ${s.escalation_rate}`);
  return { skipped, rows, summary, file: `${stem}.json` };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  run(parseArgs(process.argv.slice(2))).catch((e) => { console.error(`error: ${e.message}`); process.exit(2); });
}
