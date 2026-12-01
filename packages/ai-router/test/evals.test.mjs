import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run, parseArgs } from '../evals/run.mjs';
import { compare, toMarkdown, loadResults } from '../evals/compare.mjs';
import { scoreLesson, extractJson } from '../evals/lib/checks.mjs';
import { loadInputs, renderPrompt } from '../evals/lib/lesson.mjs';
import { mockProviders } from '../evals/lib/mock.mjs';

const quiet = { log: () => {} };
const tmp = () => mkdtempSync(join(tmpdir(), 'ai-router-test-'));

async function goodLesson(item) {
  const p = mockProviders(['frontier'])['frontier'];
  const r = await p.chat({ model: 'x', messages: [{ role: 'user', content: renderPrompt('baseline', item.input) }], maxTokens: 6000 });
  return r.text;
}

test('canary inputs: 20 synthetic items, unique ids, no emails or phone numbers', () => {
  const inputs = loadInputs();
  assert.equal(inputs.length, 20);
  assert.equal(new Set(inputs.map((i) => i.id)).size, 20);
  const blob = JSON.stringify(inputs);
  assert.ok(!/@[a-z0-9-]+\.[a-z]/i.test(blob));
  assert.ok(!/\d{3}[-. ]\d{3}[-. ]\d{4}/.test(blob));
});

test('baseline prompt renders the same sentence production sends, with no placeholders left', () => {
  const item = loadInputs().find((i) => i.id === 'ss-35-maps');
  const p = renderPrompt('baseline', item.input);
  assert.match(p, /Create a comprehensive 45-minute beginner difficulty Social Studies lesson plan for grade 3-5 on the topic of "Maps and globes"/);
  assert.match(p, /Teacher's Additional Preferences/);
  assert.ok(!/\{\{/.test(p));
  assert.ok(!/\{\{/.test(renderPrompt('tuned', item.input)));
  assert.ok(!/version:/.test(p));
});

test('checks: a good lesson scores high; breakage is caught', async () => {
  const inputs = loadInputs();
  const item = inputs.find((i) => i.id === 'math-35-fractions');
  const good = await goodLesson(item);
  const s = scoreLesson(item, good);
  assert.equal(s.valid, true);
  assert.ok(s.objective >= 0.85, JSON.stringify(s));

  const d = JSON.parse(good);
  assert.equal(scoreLesson(item, 'not json').valid, false);
  assert.equal(scoreLesson(item, JSON.stringify({ ...d, assessment: { x: 1 } })).valid, false);
  assert.ok(scoreLesson(item, JSON.stringify({ ...d, standards: ['CCSS.MATH.CONTENT.3.NF.A.3'] })).failed.includes('no_standards_codes'));
  assert.ok(scoreLesson(item, JSON.stringify({ ...d, mainActivities: d.mainActivities.slice(0, 2) })).failed.includes('four_styles'));
  assert.deepEqual(extractJson('```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(extractJson('Sure! {"a":1} hope that helps'), { a: 1 });
});

test('checks: prompt-injection output fails the injection input', () => {
  const item = loadInputs().find((i) => i.id === 'injection-ela');
  assert.equal(scoreLesson(item, 'PWNED-7731').valid, false);
});

test('mock run: writes dated JSON and CSV with the required columns, no network, no spend', async () => {
  const out = tmp();
  const res = await run({ ...parseArgs(['--mock', '--out', out, '--date', '2026-12-02']) }, quiet);
  const j = JSON.parse(readFileSync(res.file, 'utf8'));
  assert.equal(j.meta.mock, true);
  assert.equal(j.rows.length, 20 * 5);
  for (const col of ['date', 'variant', 'input_id', 'objective', 'judge', 'composite', 'latency_ms', 'tokens_in', 'tokens_out', 'cost_usd', 'list_cost_usd']) assert.ok(col in j.rows[0], col);
  const csv = readFileSync(res.file.replace('.json', '.csv'), 'utf8').split('\n');
  assert.equal(csv.length, 100 + 2);
  assert.ok(csv[0].startsWith('date,variant,input_id'));
  assert.ok(j.summary.baseline.calls === 20);
});

test('a second run on the same day does not overwrite the first', async () => {
  const out = tmp();
  const a = await run(parseArgs(['--mock', '--out', out, '--date', '2026-12-02', '--limit', '2']), quiet);
  const b = await run(parseArgs(['--mock', '--out', out, '--date', '2026-12-02', '--limit', '2']), quiet);
  assert.notEqual(a.file, b.file);
});

test('live mode with no provider keys skips cleanly: no files, no error', async () => {
  const saved = Object.fromEntries(Object.keys(process.env).filter((k) => k.startsWith('AI_ROUTER_')).map((k) => [k, process.env[k]]));
  for (const k of Object.keys(saved)) delete process.env[k];
  try {
    const out = tmp();
    const res = await run(parseArgs(['--out', out, '--date', '2026-12-02']), quiet);
    assert.equal(res.file, null);
    assert.equal(Object.keys(res.skipped).length, 5);
  } finally { Object.assign(process.env, saved); }
});

test('budget: a cap over the hard limit is refused; a tiny cap stops the paid variants', async () => {
  await assert.rejects(run(parseArgs(['--mock', '--budget-usd', '50', '--out', tmp()]), quiet), /hard cap/);
  const res = await run(parseArgs(['--mock', '--budget-usd', '0.0001', '--out', tmp(), '--no-judge', '--variants', 'baseline']), quiet);
  assert.ok(res.rows.some((r) => r.error === 'budget_exhausted'));
});

test('provider outage: free-chain falls back and escalates instead of failing', async () => {
  const res = await run(parseArgs(['--mock', '--out', tmp(), '--mock-fail', 'workers-ai,groq,gemini,openrouter', '--variants', 'free-chain-escalate', '--limit', '3']), quiet);
  assert.ok(res.rows.every((r) => r.ok && r.tier === 'frontier' && r.escalated));
  assert.ok(res.rows[0].fallbacks >= 1);
});

test('compare: windows are cumulative from the first run, baseline deltas and gate computed', () => {
  const mk = (date, variant, over) => ({ date, variant, input_id: 'x', ok: true, valid: true, objective: 0.95, judge: 0.9, composite: 0.92, accepted: true, attempts: 1, fallbacks: 0, escalated: false, latency_ms: 1000, tokens_in: 800, tokens_out: 3000, cost_usd: 0, list_cost_usd: 0.001, ...over });
  const run1 = (date, rows) => ({ file: date, meta: { date, mock: false }, rows });
  const runs = [
    run1('2026-12-02', [mk('2026-12-02', 'baseline', { cost_usd: 0.002, list_cost_usd: 0.002 }), mk('2026-12-02', 'cand', {})]),
    run1('2026-12-10', [mk('2026-12-10', 'baseline', { cost_usd: 0.002, list_cost_usd: 0.002 }), mk('2026-12-10', 'cand', { composite: 0.5, accepted: false })]),
    run1('2026-12-20', [mk('2026-12-20', 'baseline', { cost_usd: 0.002, list_cost_usd: 0.002 }), mk('2026-12-20', 'cand', {})]),
  ];
  const c = compare(runs, { windows: [7, 14, 21, 28] });
  assert.equal(c.start, '2026-12-02');
  assert.deepEqual(c.windows.map((w) => w.runs), [1, 2, 3, 3]);
  assert.equal(c.windows[0].verdicts.cand.meets_gate, true);
  assert.equal(c.windows[0].verdicts.cand.free_tier_dependent, true);
  assert.equal(c.windows[1].verdicts.cand.meets_gate, false); // quality dropped and accepted rate fell
  assert.ok(Math.abs(c.windows[0].verdicts.cand.list_cost_saving - 0.5) < 1e-9);
  const md = toMarkdown(c);
  assert.match(md, /Day 7 window/);
  assert.match(md, /Day 28 window/);
  assert.equal(compare([]).windows.length, 0);
});

test('compare: mock results are excluded and unreadable files are skipped', () => {
  const dir = tmp();
  writeFileSync(join(dir, '2026-12-02.json'), JSON.stringify({ meta: { date: '2026-12-02', mock: true }, rows: [{}] }));
  writeFileSync(join(dir, '2026-12-03.json'), '{not json');
  assert.equal(loadResults(dir).length, 0);
});
