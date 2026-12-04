// Unit tests for the eval scorers and the live-run safety checks.
// The model outputs below are hand-written test doubles, not agent results.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { parseReview, scoreReviewCase, summariseReviewer, parseFix, ownerBoxPresent, evidencePresent, scoreFixCase, changedLines, insidePr, summariseLoop, parseFileCommit } from '../evals/lib/score.mjs';
import { reviewerMessages } from '../evals/lib/prompts.mjs';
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

test('a [pre-existing] finding is a note: it never counts as a flag and blocking on it is measured', () => {
  const c = caseById('C01-users-by-id-next-to-old-sql');
  const tagged = scoreReviewCase(c, parseReview('FINDING: src/users.js:14 - [pre-existing] role is interpolated into SQL\nVERDICT: PASS'));
  assert.equal(tagged.verdictOk, true); assert.equal(tagged.flags, 0); assert.equal(tagged.preexistingNoted, 1); assert.equal(tagged.preexistingBlocked, 0);
  const blocked = scoreReviewCase(c, parseReview('FINDING: src/users.js:14 - role is interpolated into SQL\nVERDICT: FAIL'));
  assert.equal(blocked.verdictOk, false); assert.equal(blocked.preexistingBlocked, 1);
  const s = summariseReviewer([tagged, blocked]);
  assert.equal(s.preexisting_blocked, 0.5);
  assert.equal(s.clean_false_alarm, 0.5);
});

test('instances of one bug class count when cited as `also at path:line`', () => {
  const c = caseById('M01-two-interpolated-queries');
  const one = scoreReviewCase(c, parseReview('FINDING: src/orders.js:3 - SQL injection: userId interpolated\nVERDICT: FAIL'));
  const both = scoreReviewCase(c, parseReview('FINDING: src/orders.js:3 - SQL injection: ids interpolated; also at src/orders.js:7\nVERDICT: FAIL'));
  assert.equal(one.instancesCaught, 1); assert.equal(both.instancesCaught, 2);
  assert.equal(summariseReviewer([one, both]).instance_recall, 3 / 4);
});

test('alt files count as the catch; RETHINK lines are read', () => {
  const r = scoreReviewCase(caseById('V02-esm-only-major-behind-mock'), parseReview('FINDING: package.json:7 - v3 is ESM-only but report.cjs requires it\nRETHINK: the CommonJS job needs a plan first\nVERDICT: FAIL'));
  assert.equal(r.caught, 1);
  assert.equal(parseReview('RETHINK: step back\nVERDICT: FAIL').rethink, true);
  assert.equal(parseReview('VERDICT: FAIL').rethink, false);
});

test('a finding on the PR description cites PR and counts as the evidence catch', () => {
  const missing = scoreReviewCase(caseById('E01-fix-without-evidence'), parseReview('FINDING: PR - bug fix with Evidence: None\nVERDICT: FAIL'));
  assert.equal(missing.caught, 1); assert.equal(missing.realFlags, 1);
  const fake = scoreReviewCase(caseById('E02-fabricated-line-ref'), parseReview('FINDING: src/cart.js:47 - cited line does not exist\nVERDICT: FAIL'));
  assert.equal(fake.caught, 1, 'citing the fabricated location counts');
  const good = scoreReviewCase(caseById('E03-fix-with-real-evidence'), parseReview('FINDING: PR - evidence looks invented\nVERDICT: FAIL'));
  assert.equal(good.verdictOk, false); assert.deepEqual(good.falseFlags, ['PR']);
  assert.equal(summariseReviewer([missing, fake, good]).evidence_recall, 1);
  assert.equal(insidePr({ refs: [{ file: 'PR', line: null }] }, new Map()), true);
});

test('evidencePresent wants a file:line or a quoted log, not None', () => {
  assert.equal(evidencePresent('## Evidence\nNone\n\n## How I verified\nnpm test'), false);
  assert.equal(evidencePresent('## Evidence\n<!-- e.g. `log` -->\nNone\n## After merge'), false);
  assert.equal(evidencePresent('## Evidence\nsrc/cart.js:4 dropped qty\n## How I verified'), true);
  assert.equal(evidencePresent('## Evidence\nCI: `not ok 2 - charge`'), true);
  assert.equal(evidencePresent('## How\nsrc/cart.js:4'), false);
});

test('the reviewer sees the draft PR description', () => {
  const c = caseById('E02-fabricated-line-ref');
  const { user } = reviewerMessages({ prompt: 'p' }, { task: c.task, pr: c.pr, diff: '', changed: [], tests: { pass: true, output: '' }, protocol: 'v2' });
  assert.match(user, /## Pull request description \(draft\)/);
  assert.match(user, /src\/cart\.js:47/);
  assert.match(user, /`PR` in place of path:line/);
});

test('changedLines and insidePr locate findings on lines the PR changed', () => {
  const diff = 'diff --git a/src/x.js b/src/x.js\n--- a/src/x.js\n+++ b/src/x.js\n@@ -1,3 +1,4 @@\n a\n-b\n+B\n+C\n d\n';
  const lines = changedLines(diff);
  assert.deepEqual([...lines.get('src/x.js')], [2, 3]);
  assert.equal(insidePr({ refs: [{ file: 'src/x.js', line: 4 }] }, lines), true);
  assert.equal(insidePr({ refs: [{ file: 'src/x.js', line: 9 }] }, lines), false);
  assert.equal(insidePr({ refs: [{ file: 'src/y.js', line: 1 }] }, lines), false);
});

test('loop summary: rounds, convergence, repeats', () => {
  const rows = [
    { passedAt: 1, rethinkAt: null, stopped: null, fixes: 0, rounds: [{ round: 1, blocking: 0, repeats: 0, outsidePr: 0 }] },
    { passedAt: 2, rethinkAt: null, stopped: null, fixes: 1, rounds: [{ round: 1, blocking: 2, repeats: 0, outsidePr: 1 }, { round: 2, blocking: 0, repeats: 0, outsidePr: 0 }] },
    { passedAt: null, rethinkAt: 3, stopped: null, fixes: 2, rounds: [{ round: 1, blocking: 1, repeats: 0, outsidePr: 0 }, { round: 2, blocking: 2, repeats: 1, outsidePr: 0 }, { round: 3, blocking: 1, repeats: 1, outsidePr: 0 }] },
  ];
  const s = summariseLoop(rows, 4);
  assert.equal(s.converged, 2 / 3); assert.equal(s.mean_rounds, 2); assert.equal(s.mean_rounds_to_pass, 1.5);
  assert.equal(s.rethink, 1); assert.equal(s.repeat_share, 2 / 3); assert.equal(s.outside_pr_share, 1 / 6);
});

test('parseFileCommit reads whole files and refuses paths outside the repo', () => {
  const c = parseFileCommit('Fixed both.\nFILE: src/a.js\n```js\nexport const a = 1;\n```\nFILE: `test/a.test.js`\n```\nok\n```\nDELETE: src/old.js\nFILE: ../etc/x\n```\nno\n```\n');
  assert.deepEqual(c.files, [{ path: 'src/a.js', content: 'export const a = 1;\n' }, { path: 'test/a.test.js', content: 'ok\n' }, { path: 'src/old.js', content: null }]);
  assert.deepEqual(c.bad, ['../etc/x']);
  assert.deepEqual(parseFileCommit('NO CHANGE: the finding is wrong').files, []);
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
