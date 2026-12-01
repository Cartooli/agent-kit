// Row-level metrics shared by run.mjs (per-run summary) and compare.mjs (windowed summary).

export const ACCEPT = { minObjective: 0.85, minJudge: 0.7 };

export const composite = (objective, judge) => (judge == null ? objective : Number((0.4 * objective + 0.6 * judge).toFixed(4)));
export const isAccepted = (r) => !!r.valid && r.objective >= ACCEPT.minObjective && (r.judge == null || r.judge >= ACCEPT.minJudge);

const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
function pct(xs, p) {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)];
}
const r4 = (x) => (x == null ? null : Number(x.toFixed(4)));

export function summarize(rows) {
  const n = rows.length;
  if (!n) return { calls: 0 };
  const ok = rows.filter((r) => r.ok);
  const judged = ok.filter((r) => r.judge != null);
  const accepted = rows.filter(isAccepted);
  const cost = rows.reduce((a, r) => a + (r.cost_usd || 0), 0);
  const list = rows.reduce((a, r) => a + (r.list_cost_usd || 0), 0);
  const attempts = rows.reduce((a, r) => a + (r.attempts || 0), 0);
  return {
    calls: n,
    ok_rate: r4(ok.length / n),
    valid_rate: r4(rows.filter((r) => r.valid).length / n),
    accepted_rate: r4(accepted.length / n),
    objective_mean: r4(mean(ok.map((r) => r.objective))),
    judge_mean: r4(mean(judged.map((r) => r.judge))),
    judged_calls: judged.length,
    composite_mean: r4(mean(rows.map((r) => (r.ok ? r.composite : 0)))),
    latency_p50_ms: pct(ok.map((r) => r.latency_ms), 50),
    latency_p95_ms: pct(ok.map((r) => r.latency_ms), 95),
    tokens_in_mean: r4(mean(ok.map((r) => r.tokens_in))),
    tokens_out_mean: r4(mean(ok.map((r) => r.tokens_out))),
    cost_per_call_usd: r4(cost / n),
    list_cost_per_call_usd: r4(list / n),
    cost_per_accepted_usd: accepted.length ? r4(cost / accepted.length) : null,
    list_cost_per_accepted_usd: accepted.length ? r4(list / accepted.length) : null,
    fallback_rate: attempts ? r4(rows.reduce((a, r) => a + (r.fallbacks || 0), 0) / attempts) : 0,
    escalation_rate: r4(rows.filter((r) => r.escalated).length / n),
  };
}
