#!/usr/bin/env node
// Summarize dated results across the 7 / 14 / 21 / 28-day windows (cumulative from the first run).
// Usage: node evals/compare.mjs --dir <folder with result *.json, searched recursively> [--start YYYY-MM-DD] [--windows 7,14,21,28] [--json]
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { summarize } from './lib/stats.mjs';

const DAY = 86_400_000;
const dayNum = (d) => Math.floor(Date.parse(`${d}T00:00:00Z`) / DAY);

export function loadResults(dir) {
  const files = [];
  const walk = (d) => { for (const n of readdirSync(d)) { const p = join(d, n); statSync(p).isDirectory() ? walk(p) : /^\d{4}-\d{2}-\d{2}(-\d+)?\.json$/.test(n) && files.push(p); } };
  walk(dir);
  const runs = [];
  for (const f of files.sort()) {
    try {
      const j = JSON.parse(readFileSync(f, 'utf8'));
      if (j?.meta?.date && Array.isArray(j.rows) && !j.meta.mock) runs.push({ file: f, meta: j.meta, rows: j.rows });
    } catch { /* skip unreadable file */ }
  }
  return runs;
}

/** Cumulative windows: window N = every run from `start` up to (not including) start + N days. */
export function compare(runs, { start, windows = [7, 14, 21, 28], baseline = 'baseline', gate } = {}) {
  if (!runs.length) return { start: null, windows: [] };
  const first = start || runs.map((r) => r.meta.date).sort()[0];
  const s0 = dayNum(first);
  const last = Math.max(...runs.map((r) => dayNum(r.meta.date)));
  const g = { maxQualityDrop: 0.05, minCostSaving: 0.5, minAcceptedRate: 0.9, ...(gate || runs[0].meta.gate || {}) };
  const out = [];
  for (const n of windows) {
    const inWin = runs.filter((r) => dayNum(r.meta.date) >= s0 && dayNum(r.meta.date) < s0 + n);
    const rows = inWin.flatMap((r) => r.rows);
    const variants = [...new Set(rows.map((r) => r.variant))];
    const per = Object.fromEntries(variants.map((v) => [v, summarize(rows.filter((r) => r.variant === v))]));
    const base = per[baseline];
    const verdicts = {};
    for (const v of variants) {
      if (v === baseline || !base?.calls) continue;
      const s = per[v];
      // Use list cost (what the same calls cost off the free tier) so free-tier zero cost doesn't flatter the result.
      const saving = base.list_cost_per_call_usd ? 1 - s.list_cost_per_call_usd / base.list_cost_per_call_usd : null;
      const qDrop = base.composite_mean != null ? base.composite_mean - s.composite_mean : null;
      verdicts[v] = {
        quality_delta: qDrop == null ? null : Number((-qDrop).toFixed(4)),
        list_cost_saving: saving == null ? null : Number(saving.toFixed(4)),
        free_tier_dependent: (s.cost_per_call_usd || 0) < (s.list_cost_per_call_usd || 0),
        meets_gate: qDrop != null && saving != null && qDrop <= g.maxQualityDrop && saving >= g.minCostSaving && s.accepted_rate >= g.minAcceptedRate,
      };
    }
    out.push({ days: n, covered: last >= s0 + n - 1, runs: inWin.length, dates: [...new Set(inWin.map((r) => r.meta.date))].sort(), variants: per, verdicts });
  }
  return { start: first, last_run_date: new Date(last * DAY).toISOString().slice(0, 10), gate: g, baseline, windows: out };
}

const f = (x, d = 3) => (x == null ? 'n/a' : Number(x).toFixed(d));
const pct = (x) => (x == null ? 'n/a' : `${(x * 100).toFixed(1)}%`);

export function toMarkdown(c) {
  if (!c.windows.length) return '# AI router pilot comparison\n\nNo result files found yet.\n';
  const L = [`# AI router pilot comparison`, '', `Start: ${c.start}. Latest run: ${c.last_run_date}. Baseline: \`${c.baseline}\`. Gate (suggestion only, the owner decides): quality drop <= ${c.gate.maxQualityDrop}, list-cost saving >= ${pct(c.gate.minCostSaving)}, accepted rate >= ${pct(c.gate.minAcceptedRate)}.`, ''];
  for (const w of c.windows) {
    L.push(`## Day ${w.days} window${w.covered ? '' : ' (not complete yet)'}: ${w.runs} run(s) on ${w.dates.length} day(s)`, '');
    if (!w.runs) { L.push('No runs in this window.', ''); continue; }
    L.push('| variant | calls | accepted | objective | judge | composite | p50 ms | p95 ms | tokens in/out | $/call paid | $/call list | $/accepted list | fallback | escalated | vs baseline: quality | list-cost saving | gate |');
    L.push('|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|');
    for (const [v, s] of Object.entries(w.variants)) {
      const d = w.verdicts[v];
      L.push(`| ${v} | ${s.calls} | ${pct(s.accepted_rate)} | ${f(s.objective_mean)} | ${f(s.judge_mean)} (${s.judged_calls}) | ${f(s.composite_mean)} | ${s.latency_p50_ms ?? 'n/a'} | ${s.latency_p95_ms ?? 'n/a'} | ${Math.round(s.tokens_in_mean || 0)}/${Math.round(s.tokens_out_mean || 0)} | $${f(s.cost_per_call_usd, 5)} | $${f(s.list_cost_per_call_usd, 5)} | ${s.list_cost_per_accepted_usd == null ? 'n/a' : `$${f(s.list_cost_per_accepted_usd, 5)}`} | ${pct(s.fallback_rate)} | ${pct(s.escalation_rate)} | ${d ? f(d.quality_delta, 3) : 'baseline'} | ${d ? pct(d.list_cost_saving) : ''} | ${d ? (d.meets_gate ? 'meets' : 'no') + (d.free_tier_dependent ? ' (free-tier)' : '') : ''} |`);
    }
    L.push('');
  }
  L.push('Notes: composite = 0.4 x objective + 0.6 x judge (objective only when no judge ran). "list" cost is what the same calls would cost off the free tier. Fallback = share of provider attempts that errored (rate limits and outages show up here). Mock runs are excluded.', '');
  return L.join('\n');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const a = process.argv.slice(2);
  const arg = (k, d) => (a.includes(k) ? a[a.indexOf(k) + 1] : d);
  const dir = arg('--dir', new URL('./results', import.meta.url).pathname);
  const windows = arg('--windows', '7,14,21,28').split(',').map(Number);
  const c = compare(loadResults(dir), { start: arg('--start'), windows });
  console.log(a.includes('--json') ? JSON.stringify(c, null, 2) : toMarkdown(c));
}
