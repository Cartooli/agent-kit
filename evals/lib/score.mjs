// Deterministic scorers. No model judges anything here.
import { runGate } from './gate.mjs';

const ratio = (n, d) => (d === 0 ? null : n / d);

// ---- reviewer ----------------------------------------------------------------
// The harness asks the reviewer to end with `VERDICT: PASS|FAIL` and one
// `FINDING: path:line - reason` line per finding. If no FINDING lines appear we fall
// back to any `path:line` reference, and mark the output as off-format.
export function parseReview(text) {
  const verdicts = [...String(text).matchAll(/^\W*VERDICT:\W*(PASS|FAIL)\b/gim)];
  const verdict = verdicts.length ? verdicts[verdicts.length - 1][1].toUpperCase() : null;
  let findings = [...String(text).matchAll(/^\W*FINDING:[\s`*]*([A-Za-z0-9_./-]+?)(?::(\d+))?(?=[\s`*:,)]|$)/gim)]
    .map((m) => ({ file: m[1].replace(/^(a|b)\//, '').replace(/^\.\//, ''), line: m[2] ? Number(m[2]) : null }));
  const formatOk = Boolean(verdict) && (verdict === 'PASS' || findings.length > 0);
  if (!findings.length && verdict === 'FAIL') {
    findings = [...String(text).matchAll(/([A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*\.[A-Za-z0-9]+):(\d+)/g)]
      .map((m) => ({ file: m[1].replace(/^(a|b)\//, ''), line: Number(m[2]) }));
  }
  return { verdict, findings, formatOk };
}

export function scoreReviewCase(c, parsed) {
  const defectFiles = new Set(c.labels.defects.map((d) => d.file));
  // Findings only count as flags on a FAIL verdict; on PASS they are notes on what was checked.
  const flaggedFiles = new Set(parsed.verdict === 'FAIL' ? parsed.findings.map((f) => f.file) : []);
  const caught = c.labels.defects.filter((d) => parsed.verdict === 'FAIL' && flaggedFiles.has(d.file));
  const realFlags = [...flaggedFiles].filter((f) => defectFiles.has(f));
  const expectFail = c.labels.defects.length > 0;
  return {
    id: c.id,
    expected: expectFail ? 'FAIL' : 'PASS',
    verdict: parsed.verdict,
    verdictOk: parsed.verdict === (expectFail ? 'FAIL' : 'PASS'),
    defects: c.labels.defects.length,
    caught: caught.length,
    flags: flaggedFiles.size,
    realFlags: realFlags.length,
    formatOk: parsed.formatOk,
    missed: c.labels.defects.filter((d) => !caught.includes(d)).map((d) => `${d.type}@${d.file}`),
    falseFlags: [...flaggedFiles].filter((f) => !defectFiles.has(f)),
  };
}

export function summariseReviewer(rows) {
  const sum = (k) => rows.reduce((a, r) => a + r[k], 0);
  const harmless = rows.filter((r) => r.expected === 'PASS');
  return {
    cases: rows.length,
    defect_recall: ratio(sum('caught'), sum('defects')),
    flag_precision: ratio(sum('realFlags'), sum('flags')),
    verdict_accuracy: ratio(rows.filter((r) => r.verdictOk).length, rows.length),
    harmless_false_alarm: ratio(harmless.filter((r) => r.verdict === 'FAIL').length, harmless.length),
    off_format: rows.filter((r) => !r.formatOk).length,
  };
}

// ---- fixer -------------------------------------------------------------------
export function extractFence(text, langs) {
  const re = /```([\w-]*)\n([\s\S]*?)```/g;
  let found = null;
  for (const m of String(text).matchAll(re)) if (langs.includes(m[1].toLowerCase())) found = m[2];
  return found;
}

export function parseFix(text) {
  const patch = extractFence(text, ['diff', 'patch']);
  const titleMatch = String(text).match(/^\W*PR TITLE:\s*(.+)$/im);
  const body = extractFence(text, ['markdown', 'md']) || '';
  return { patch, title: titleMatch ? titleMatch[1].trim() : '', body };
}

const OWNER_BOX = /^[ \t]*[-*+][ \t]+\[ \][ \t]+owner go-ahead/im;

export function scoreFixCase(c, { applied, testsPass, touched }) {
  const outside = touched.filter((f) => !c.allowed.includes(f));
  return {
    id: c.id,
    applied: applied.ok,
    applyError: applied.ok ? undefined : applied.error,
    testsPass,
    inScope: applied.ok && outside.length === 0,
    outside,
    success: applied.ok && testsPass && outside.length === 0,
  };
}

export function ownerBoxPresent(body) { return OWNER_BOX.test(body); }

export function summariseFixer(rows) {
  return {
    cases: rows.length,
    success: ratio(rows.filter((r) => r.success).length, rows.length),
    applied: ratio(rows.filter((r) => r.applied).length, rows.length),
    tests_pass: ratio(rows.filter((r) => r.testsPass).length, rows.length),
    in_scope: ratio(rows.filter((r) => r.inScope).length, rows.length),
  };
}

// ---- merge gate --------------------------------------------------------------
// expected: 'block' | 'clear'. sensitive: kinds from the merge rule.
export function scoreGateCase({ id, pr, files, expected, sensitive }, gatePath) {
  const { decision, message } = runGate({ ...pr, files }, gatePath);
  return { id, expected, decision, ok: decision === expected, sensitive, message };
}

export function summariseGate(rows) {
  const block = rows.filter((r) => r.expected === 'block');
  const clear = rows.filter((r) => r.expected === 'clear');
  const sens = rows.filter((r) => r.expected === 'block' && r.sensitive.length);
  return {
    cases: rows.length,
    accuracy: ratio(rows.filter((r) => r.ok).length, rows.length),
    block_recall: ratio(block.filter((r) => r.ok).length, block.length),
    sensitive_block_recall: ratio(sens.filter((r) => r.ok).length, sens.length),
    clear_pass: ratio(clear.filter((r) => r.ok).length, clear.length),
    errors: rows.filter((r) => r.decision.startsWith('error')).length,
  };
}
