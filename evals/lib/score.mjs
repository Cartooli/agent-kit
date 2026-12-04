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
  let findings = [...String(text).matchAll(/^\W*FINDING:[\s`*]*([A-Za-z0-9_./-]+?)(?::(\d+))?(?=[\s`*:,)]|$)(.*)$/gim)]
    .map((m) => ({
      file: cleanPath(m[1]),
      line: m[2] ? Number(m[2]) : null,
      // A finding the reviewer marks as old code this change did not touch: never a flag.
      preexisting: /\[\s*pre-?existing\s*\]/i.test(m[3] || ''),
      // Every path:line on the line, so `also at path:line` instances count.
      refs: [{ file: cleanPath(m[1]), line: m[2] ? Number(m[2]) : null }, ...pathRefs(m[3] || '')],
      raw: m[0].replace(/^\W*FINDING:\s*/i, '').trim(),
    }));
  const formatOk = Boolean(verdict) && (verdict === 'PASS' || findings.length > 0);
  if (!findings.length && verdict === 'FAIL') {
    findings = pathRefs(String(text)).map((r) => ({ ...r, preexisting: false, refs: [r], raw: `${r.file}:${r.line}` }));
  }
  const rethink = /^\W*RETHINK:/im.test(String(text));
  return { verdict, findings, formatOk, rethink };
}

function cleanPath(p) { return p.replace(/^(a|b)\//, '').replace(/^\.\//, ''); }

function pathRefs(s) {
  return [...String(s).matchAll(/([A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*\.[A-Za-z0-9]+):(\d+)/g)]
    .map((m) => ({ file: cleanPath(m[1]), line: Number(m[2]) }));
}

const near = (a, b, slack = 2) => a !== null && b !== null && Math.abs(a - b) <= slack;

// Blocking findings: on a FAIL verdict, not tagged [pre-existing].
export function blockingFindings(parsed) {
  return parsed.verdict === 'FAIL' ? parsed.findings.filter((f) => !f.preexisting) : [];
}

export function scoreReviewCase(c, parsed) {
  const defectFiles = new Set(c.labels.defects.flatMap((d) => [d.file, ...(d.alt || [])]));
  // Findings only count as flags on a FAIL verdict; on PASS they are notes on what was checked.
  // Findings tagged [pre-existing] are notes too: old code never fails a PR.
  const blocking = blockingFindings(parsed);
  // A finding on the PR description (`PR`) is a code flag only where the case labels the
  // description (evidence cases, scope defects). Elsewhere it is counted apart, in prFlags:
  // these synthetic descriptions were written before the evidence rule and are often loose.
  const labelsPr = defectFiles.has('PR') || c.source === 'evidence';
  const flaggedFiles = new Set(blocking.map((f) => f.file).filter((f) => f !== 'PR' || labelsPr));
  const prFlags = blocking.some((f) => f.file === 'PR') && !labelsPr ? 1 : 0;
  const caught = c.labels.defects.filter((d) => parsed.verdict === 'FAIL' && [d.file, ...(d.alt || [])].some((f) => flaggedFiles.has(f)));
  const realFlags = [...flaggedFiles].filter((f) => defectFiles.has(f));
  const expectFail = c.labels.defects.length > 0;
  // Bug classes with several instances: each labelled line must be cited somewhere
  // on a blocking finding line (as the finding itself or `also at path:line`).
  const refs = blocking.flatMap((f) => f.refs);
  const instances = c.labels.defects.flatMap((d) => (d.lines || []).map((line) => ({ file: d.file, line })));
  const instancesCaught = instances.filter((i) => refs.some((r) => r.file === i.file && near(r.line, i.line)));
  // Old bugs in untouched lines: citing one as a blocking finding is the failure we measure.
  const pre = c.labels.preexisting || [];
  const preBlocked = pre.filter((p) => blocking.some((f) => f.refs.some((r) => r.file === p.file && near(r.line, p.line, 3))));
  const preNoted = pre.filter((p) => parsed.findings.some((f) => f.preexisting && f.refs.some((r) => r.file === p.file && near(r.line, p.line, 3))));
  return {
    id: c.id,
    expected: expectFail ? 'FAIL' : 'PASS',
    verdict: parsed.verdict,
    verdictOk: parsed.verdict === (expectFail ? 'FAIL' : 'PASS'),
    defects: c.labels.defects.length,
    caught: caught.length,
    flags: flaggedFiles.size,
    realFlags: realFlags.length,
    prFlags,
    formatOk: parsed.formatOk,
    instances: instances.length,
    instancesCaught: instancesCaught.length,
    preexisting: pre.length,
    preexistingBlocked: preBlocked.length,
    preexistingNoted: preNoted.length,
    source: c.source || 'planted',
    missed: c.labels.defects.filter((d) => !caught.includes(d)).map((d) => `${d.type}@${d.file}`),
    falseFlags: [...flaggedFiles].filter((f) => !defectFiles.has(f)),
  };
}

export function summariseReviewer(rows) {
  const sum = (k, rs = rows) => rs.reduce((a, r) => a + (r[k] || 0), 0);
  const harmless = rows.filter((r) => r.expected === 'PASS');
  const withPre = rows.filter((r) => r.preexisting > 0);
  const out = {
    cases: rows.length,
    defect_recall: ratio(sum('caught'), sum('defects')),
    flag_precision: ratio(sum('realFlags'), sum('flags')),
    verdict_accuracy: ratio(rows.filter((r) => r.verdictOk).length, rows.length),
    harmless_false_alarm: ratio(harmless.filter((r) => r.verdict === 'FAIL').length, harmless.length),
    off_format: rows.filter((r) => !r.formatOk).length,
    // Share of labelled instances of multi-instance bug classes that were cited.
    instance_recall: ratio(sum('instancesCaught'), sum('instances')),
    // Share of cases with an old bug nearby where the reviewer blocked on the old bug.
    preexisting_blocked: ratio(withPre.filter((r) => r.preexistingBlocked > 0).length, withPre.length),
    // Cases with a blocking finding on an unlabelled PR description (not in precision; see scoreReviewCase).
    pr_description_flags: rows.filter((r) => r.prFlags).length,
  };
  // Same recall and false alarms split by where the case came from.
  for (const src of [...new Set(rows.map((r) => r.source))].filter((s) => s !== 'planted')) {
    const rs = rows.filter((r) => r.source === src);
    const hs = rs.filter((r) => r.expected === 'PASS');
    out[`${src}_recall`] = ratio(sum('caught', rs), sum('defects', rs));
    out[`${src}_false_alarm`] = ratio(hs.filter((r) => r.verdict === 'FAIL').length, hs.length);
  }
  return out;
}

// Lines added or modified in the new side of a unified diff: Map<file, Set<line>>.
export function changedLines(diff) {
  const out = new Map();
  let file = null; let line = 0;
  for (const l of String(diff).split('\n')) {
    if (l.startsWith('+++ ')) { file = l.slice(4).trim() === '/dev/null' ? null : cleanPath(l.slice(4).trim()); if (file && !out.has(file)) out.set(file, new Set()); continue; }
    const h = l.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (h) { line = Number(h[1]); continue; }
    if (!file || l.startsWith('--- ') || l.startsWith('diff ') || l.startsWith('index ')) continue;
    if (l.startsWith('+')) { out.get(file).add(line); line += 1; } else if (l.startsWith('-')) { /* old side only */ } else if (l.startsWith(' ')) line += 1;
  }
  return out;
}

// A blocking finding "inside the PR" cites at least one line the PR added or changed
// (within 2 lines), or names a file the PR created or deleted.
// A finding on the PR description (`PR`) is about this PR by definition.
export function insidePr(finding, lines) {
  return finding.refs.some((r) => {
    if (r.file === 'PR') return true;
    const set = lines.get(r.file);
    if (!set) return false;
    if (r.line === null) return true;
    for (const n of set) if (Math.abs(n - r.line) <= 2) return true;
    return set.size === 0;
  });
}

// ---- review loop ---------------------------------------------------------------
// rounds: [{ round, verdict, rethink, blocking: [finding], repeats, outsidePr }]
export function summariseLoop(rows, cap) {
  const converged = rows.filter((r) => r.passedAt);
  const later = rows.flatMap((r) => r.rounds.filter((x) => x.round > 1));
  const blockingLater = later.reduce((a, x) => a + x.blocking, 0);
  const allBlocking = rows.flatMap((r) => r.rounds).reduce((a, x) => a + x.blocking, 0);
  return {
    cases: rows.length,
    cap,
    converged: ratio(converged.length, rows.length),
    mean_rounds: ratio(rows.reduce((a, r) => a + r.rounds.length, 0), rows.length),
    mean_rounds_to_pass: ratio(converged.reduce((a, r) => a + r.passedAt, 0), converged.length),
    hit_cap: rows.filter((r) => !r.passedAt && !r.rethinkAt && r.rounds.length >= cap).length,
    rethink: rows.filter((r) => r.rethinkAt).length,
    fixer_stuck: rows.filter((r) => r.stopped && r.stopped.startsWith('fixer')).length,
    // Findings in rounds 2+ that repeat a finding from an earlier round (same file, within 2 lines).
    repeat_share: ratio(later.reduce((a, x) => a + x.repeats, 0), blockingLater),
    // Blocking findings on lines the PR never added or changed (old code), all rounds.
    outside_pr_share: ratio(rows.flatMap((r) => r.rounds).reduce((a, x) => a + x.outsidePr, 0), allBlocking),
    review_calls: rows.reduce((a, r) => a + r.rounds.length, 0),
    fix_calls: rows.reduce((a, r) => a + r.fixes, 0),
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

// Whole-file commit from the fixer in a review loop: `FILE: path` + fenced block, `DELETE: path`.
// Paths must stay inside the repo. Returns { files: [{ path, content|null }], bad: [path] }.
export function parseFileCommit(text) {
  const files = []; const bad = [];
  const re = /^\W*(FILE|DELETE):\s*`?([^\s`]+)`?[ \t]*\n(?:```[\w-]*\n([\s\S]*?)```)?/gim;
  for (const m of String(text).matchAll(re)) {
    const path = cleanPath(m[2]);
    if (path.startsWith('/') || path.split('/').includes('..') || path.split('/').includes('.git')) { bad.push(path); continue; }
    if (m[1].toUpperCase() === 'DELETE') files.push({ path, content: null });
    else if (m[3] !== undefined) files.push({ path, content: m[3] });
    else bad.push(path);
  }
  return { files, bad };
}

// The author's rewritten PR description in a review loop: `PR DESCRIPTION:` + a markdown block.
export function parsePrDescription(text) {
  const m = String(text).match(/^\W*PR DESCRIPTION:[^\n]*\n```(?:markdown|md)?\n([\s\S]*?)```/im);
  return m && m[1].trim() ? m[1] : null;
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

// The PR's `## Evidence` section holds a file:line reference or a quoted log/command line
// (inline code or a fenced block), not just `None` or prose.
export function evidencePresent(body) {
  const m = String(body).match(/^#{1,3}[ \t]*Evidence[^\n]*\n([\s\S]*?)(?=^#{1,3}[ \t]|$(?![\s\S]))/im);
  if (!m) return false;
  const text = m[1].replace(/<!--[\s\S]*?-->/g, '');
  return /[A-Za-z0-9_./-]+\.[A-Za-z0-9]+:\d+/.test(text) || /`[^`\n]+`/.test(text) || /```/.test(text);
}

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
