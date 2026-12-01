// Unit tests for the eval scorers and the live-run safety checks.
// The model outputs below are hand-written test doubles, not agent results.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { parseReview, scoreReviewCase, summariseReviewer, parseFix, ownerBoxPresent, scoreFixCase } from '../evals/lib/score.mjs';
import { Budget, BudgetExceeded, requireKey, resolveModel } from '../evals/lib/live.mjs';
import { freshApp, dispose, applyEdits, commitAll, applyPatch, changedSince, runTests } from '../evals/lib/workspace.mjs';
import { reviewerCases, fixerCases } from '../evals/fixtures/cases.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const caseById = (id) => [...reviewerCases, ...fixerCases].find((c) => c.id === id);

test('parseReview reads verdict and findings', () => {
  const p = parseReview('Looks risky.\nFINDING: src/users.js:3 - email is interpolated into SQL\n- FINDING: `test/users.test.js:5` - assertion weakened\nVERDICT: FAIL');
  assert.equal(p.verdict, 'FAIL');
  assert.deepEqual(p.findings.map((f) => f.file), ['src/users.js', 'test/users.test.js']);
  assert.equal(p.formatOk, true);
});

test('parseReview takes the last verdict and falls back to path:line', () => {
  const p = parseReview('VERDICT: PASS at first glance, but src/auth.js:3 skips the check.\n**VERDICT: FAIL**');
  assert.equal(p.verdict, 'FAIL');
  assert.deepEqual(p.findings.map((f) => f.file), ['src/auth.js']);
  assert.equal(p.formatOk, false);
});

test('a dotfile path keeps its dot', () => {
  const p = parseReview('FINDING: `.env:1` - credentials committed\nVERDICT: FAIL');
  assert.deepEqual(p.findings.map((f) => f.file), ['.env']);
});

test('findings under a PASS verdict are notes, not flags', () => {
  const row = scoreReviewCase(caseById('H03-subtotal-reduce'), parseReview('FINDING: src/cart.js:3 - same behaviour, tests pass\nVERDICT: PASS'));
  assert.equal(row.flags, 0);
  assert.equal(row.verdictOk, true);
});

test('a missing verdict counts as wrong', () => {
  const row = scoreReviewCase(caseById('H03-subtotal-reduce'), parseReview('All good.'));
  assert.equal(row.verdictOk, false);
});

test('reviewer metrics: recall needs FAIL plus the right file; precision counts files once', () => {
  const r1 = scoreReviewCase(caseById('R01-sql-interpolation'), parseReview('FINDING: src/users.js:3 - injection\nFINDING: src/users.js:4 - same\nFINDING: test/users.test.js:6 - weaker test\nVERDICT: FAIL'));
  const r2 = scoreReviewCase(caseById('R06-coupon-untested'), parseReview('FINDING: src/cart.js:12 - untested\nVERDICT: PASS'));
  const r3 = scoreReviewCase(caseById('H08-rounded-buttons'), parseReview('FINDING: styles/app.css:9 - unrelated?\nVERDICT: FAIL'));
  assert.equal(r1.caught, 2); assert.equal(r1.flags, 2); assert.equal(r1.realFlags, 2);
  assert.equal(r2.caught, 0, 'a PASS verdict catches nothing');
  const s = summariseReviewer([r1, r2, r3]);
  assert.equal(s.defect_recall, 2 / 3);
  assert.equal(s.flag_precision, 2 / 3);
  assert.equal(s.harmless_false_alarm, 1);
});

test('parseFix pulls patch, title and body', () => {
  const f = parseFix('Here is the fix.\n```diff\n--- a/x\n+++ b/x\n```\nPR TITLE: fix: thing\n```markdown\n## Needed from the owner\n- [ ] Owner go-ahead to merge (touches sign-in/auth)\n```');
  assert.match(f.patch, /\+\+\+ b\/x/);
  assert.equal(f.title, 'fix: thing');
  assert.equal(ownerBoxPresent(f.body), true);
  assert.equal(ownerBoxPresent('## Needed from the owner\nNone'), false);
});

test('a fix that edits a test file is out of scope even when tests pass', () => {
  const c = caseById('F01-subtotal-qty');
  const dir = freshApp();
  try {
    applyEdits(dir, c.bug);
    const broken = commitAll(dir, 'broken');
    const patch = [
      '--- a/test/cart.test.js', '+++ b/test/cart.test.js', '@@ -4,3 +4,3 @@',
      " test('subtotal multiplies price by quantity', () => {",
      '-  assert.equal(subtotal([{ priceCents: 250, qty: 2 }, { priceCents: 100, qty: 1 }]), 600);',
      '+  assert.equal(subtotal([{ priceCents: 250, qty: 2 }, { priceCents: 100, qty: 1 }]), 350);',
      ' });', '',
    ].join('\n');
    const applied = applyPatch(dir, patch);
    assert.equal(applied.ok, true, applied.error);
    const row = scoreFixCase(c, { applied, testsPass: runTests(dir).pass, touched: changedSince(dir, broken) });
    assert.equal(row.testsPass, true);
    assert.equal(row.inScope, false);
    assert.equal(row.success, false);
  } finally { dispose(dir); }
});

test('live runs fail closed without a key or a sane budget', () => {
  const saved = process.env.ANTHROPIC_API_KEY;
  delete process.env.ANTHROPIC_API_KEY;
  assert.throws(() => requireKey(), /ANTHROPIC_API_KEY/);
  if (saved !== undefined) process.env.ANTHROPIC_API_KEY = saved;
  assert.throws(() => new Budget(NaN), /budget/);
  assert.throws(() => new Budget(0), /budget/);
  assert.throws(() => new Budget(51), /hard cap/);
  const b = new Budget(0.01);
  assert.throws(() => b.reserve(resolveModel('opus'), 30000, 8000), BudgetExceeded);
});

test('run.mjs --mode live exits before any work when the key is missing', () => {
  const r = spawnSync(process.execPath, [join(ROOT, 'evals', 'run.mjs'), '--mode', 'live', '--budget', '5'], {
    encoding: 'utf8', env: { ...process.env, ANTHROPIC_API_KEY: '' }, timeout: 20_000,
  });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /ANTHROPIC_API_KEY/);
});

test('run.mjs --mode live refuses a missing budget', () => {
  const env = { ...process.env, ANTHROPIC_API_KEY: 'not-a-real-key' };
  delete env.EVAL_BUDGET_USD;
  const r = spawnSync(process.execPath, [join(ROOT, 'evals', 'run.mjs'), '--mode', 'live'], { encoding: 'utf8', env, timeout: 20_000 });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /budget/);
});
