#!/usr/bin/env node
// agent-kit eval runner. See docs/evals/SPEC.md.
//
//   node evals/run.mjs                      offline: dataset checks + merge gate + replay of recordings (no API cost)
//   node evals/run.mjs --check              same, and exit 1 if a metric is below evals/thresholds.json
//   node evals/run.mjs --mode live --budget 5 [--agents reviewer,fixer] [--model reviewer=sonnet] [--label baseline]
//                                           live: calls the API (needs ANTHROPIC_API_KEY), writes a recording
//   --gate PATH        score a different gate.sh (e.g. a candidate change)
//   --recording FILE   replay this recording instead of evals/recordings/latest.json
//   --out DIR          output folder (default evals/out/<run-id>)
//   --protocol v1|v2   review protocol (default v2): v1 re-reviews the whole PR every round,
//                      v2 reviews only new commits after round 1 and passes earlier findings
//   --loop             also run review loops: reviewer -> fixer addresses findings (whole files) -> reviewer,
//                      up to LOOP_CAP rounds, on every case that should fail or has an old bug nearby
//                      (evidence cases excluded: the loop can't edit a PR description)
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { reviewerCases, fixerCases } from './fixtures/cases.mjs';
import { EVALS_DIR, freshApp, dispose, applyEdits, commitAll, diffBetween, filesBetween, changedSince, runTests, applyPatch, readTree, writeFiles } from './lib/workspace.mjs';
import { loadAgent } from './lib/agents.mjs';
import { DEFAULT_GATE } from './lib/gate.mjs';
import { parseReview, scoreReviewCase, summariseReviewer, parseFix, scoreFixCase, summariseFixer, scoreGateCase, summariseGate, ownerBoxPresent, evidencePresent, parseFileCommit, parsePrDescription, blockingFindings, changedLines, insidePr, summariseLoop } from './lib/score.mjs';
import { reviewerMessages, fixerMessages, addressReviewMessages } from './lib/prompts.mjs';
import { CONFIG, Budget, BudgetExceeded, requireKey, resolveModel, callModel } from './lib/live.mjs';

function parseArgs(argv) {
  const a = { mode: 'offline', agents: ['reviewer', 'fixer'], models: {}, check: false, protocol: 'v2', loop: false };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    const v = () => argv[++i];
    if (k === '--mode') a.mode = v();
    else if (k === '--agents') a.agents = v().split(',').map((s) => s.trim()).filter(Boolean);
    else if (k === '--model') { const [ag, al] = v().split('='); a.models[ag] = al; }
    else if (k === '--budget') a.budget = Number(v());
    else if (k === '--gate') a.gate = resolve(v());
    else if (k === '--recording') a.recording = resolve(v());
    else if (k === '--out') a.out = resolve(v());
    else if (k === '--label') a.label = v();
    else if (k === '--check') a.check = true;
    else if (k === '--protocol') a.protocol = v();
    else if (k === '--loop') a.loop = true;
    else throw new Error(`unknown argument ${k}`);
  }
  if (!['offline', 'live'].includes(a.mode)) throw new Error('--mode is offline or live');
  if (!['v1', 'v2'].includes(a.protocol)) throw new Error('--protocol is v1 or v2');
  return a;
}

export const LOOP_CAP = 4;

// Prepare a reviewer case: apply setup (old code already on main), then the PR's edits;
// return diff, changed files, test result.
function prepareReview(c) {
  const dir = freshApp();
  try {
    if (c.setup) applyEdits(dir, c.setup);
    const base = commitAll(dir, 'base-ref');
    applyEdits(dir, c.edits);
    const head = commitAll(dir, c.id);
    const files = filesBetween(dir, base, head);
    const tree = new Map(readTree(dir).map((f) => [f.path, f.content]));
    return {
      diff: diffBetween(dir, base, head),
      files,
      changed: files.map((p) => ({ path: p, content: tree.has(p) ? tree.get(p) : null })),
      tests: runTests(dir),
    };
  } finally { dispose(dir); }
}

// Prepare a fixer case in a live workspace; caller disposes.
function prepareFix(c) {
  const dir = freshApp();
  applyEdits(dir, c.bug);
  const broken = commitAll(dir, `${c.id} broken`);
  return { dir, broken, tests: runTests(dir), files: readTree(dir) };
}

// Score a fixer output against its case in a fresh broken workspace.
function judgeFix(c, text) {
  const { dir, broken } = prepareFix(c);
  try {
    const fix = parseFix(text);
    const applied = applyPatch(dir, fix.patch);
    const touched = applied.ok ? changedSince(dir, broken) : [];
    const testsPass = applied.ok ? runTests(dir).pass : false;
    return { fix, row: scoreFixCase(c, { applied, testsPass, touched }), touched };
  } finally { dispose(dir); }
}

// One review loop on a reviewer case. `output(agent, {id}, build)` returns a recorded or live
// result. Returns null when round 1 has no output.
async function runLoop(c, protocol, output, addCost) {
  const dir = freshApp();
  try {
    if (c.setup) applyEdits(dir, c.setup);
    const base = commitAll(dir, 'base-ref');
    applyEdits(dir, c.edits);
    let head = commitAll(dir, c.id);
    let lastReviewed = null;
    // The author may rewrite the PR description in answer to a finding on it.
    let pr = c.pr;
    const prior = []; const earlier = []; const rounds = [];
    let passedAt = null; let rethinkAt = null; let stopped = null; let fixes = 0;
    for (let round = 1; round <= LOOP_CAP; round++) {
      const tests = runTests(dir);
      const later = protocol === 'v2' && round > 1;
      const from = later ? lastReviewed : base;
      const files = filesBetween(dir, from, head);
      const tree = new Map(readTree(dir).map((f) => [f.path, f.content]));
      const key = round === 1 ? c.id : `LOOP:${c.id}:r${round}`;
      const rec = await output('reviewer', { id: key }, (agent) => reviewerMessages(agent, {
        task: c.task, pr, diff: diffBetween(dir, base, head), changed: files.map((p) => ({ path: p, content: tree.has(p) ? tree.get(p) : null })), tests,
        protocol, round, prior, incremental: later ? diffBetween(dir, lastReviewed, head) : null,
      }));
      if (!rec) { if (round === 1) return null; stopped = 'missing output'; break; }
      if (round > 1) addCost('reviewer', rec);
      const parsed = parseReview(rec.text);
      const blocking = blockingFindings(parsed);
      const prLines = changedLines(diffBetween(dir, base, head));
      const repeats = blocking.filter((f) => earlier.some((e) => e.file === f.file && e.line !== null && f.line !== null && Math.abs(e.line - f.line) <= 2)).length;
      rounds.push({ round, verdict: parsed.verdict, rethink: parsed.rethink, blocking: blocking.length, repeats: round > 1 ? repeats : 0, outsidePr: blocking.filter((f) => !insidePr(f, prLines)).length });
      if (parsed.verdict === 'PASS') { passedAt = round; break; }
      if (parsed.rethink) { rethinkAt = round; break; }
      if (round === LOOP_CAP) break;
      const frec = await output('fixer', { id: `LOOP:${c.id}:r${round}:fix` }, (agent) => addressReviewMessages(agent, { task: c.task, pr, review: rec.text, files: readTree(dir), tests }));
      if (!frec) { stopped = 'missing output'; break; }
      addCost('fixer', frec); fixes += 1;
      const commit = parseFileCommit(frec.text);
      if (commit.bad.length) { stopped = `fixer wrote an unusable path: ${commit.bad.join(', ')}`; break; }
      const newBody = parsePrDescription(frec.text);
      if (!commit.files.length && !newBody) { stopped = 'fixer made no change'; break; }
      if (newBody) pr = { ...pr, body: newBody };
      writeFiles(dir, commit.files);
      earlier.push(...blocking);
      prior.push(...blocking.map((f) => `round ${round}: ${f.raw}`));
      lastReviewed = head;
      head = commitAll(dir, `${c.id} fix ${round}`);
    }
    return { id: c.id, source: c.source || 'planted', expected: c.labels.defects.length ? 'FAIL' : 'PASS', passedAt, rethinkAt, stopped, fixes, finalTestsPass: runTests(dir).pass, rounds };
  } finally { dispose(dir); }
}

// Dataset checks: the app is green, every edit applies, every fixer bug breaks a
// test and its reverse patch fixes it, and the scorers accept a known-good fix.
function checkDataset() {
  const problems = [];
  const base = freshApp();
  try { if (!runTests(base).pass) problems.push('sample app tests fail on the base tree'); } finally { dispose(base); }
  for (const c of reviewerCases) {
    try { prepareReview(c); } catch (e) { problems.push(`${c.id}: ${e.message}`); continue; }
    if (c.setup) {
      const d = freshApp();
      try { applyEdits(d, c.setup); if (!runTests(d).pass) problems.push(`${c.id}: tests fail on the setup tree (old code must be green)`); } finally { dispose(d); }
    }
    const lines = [...c.labels.defects.flatMap((x) => (x.lines || []).map((line) => ({ file: x.file, line }))), ...(c.labels.preexisting || [])];
    if (lines.length) {
      const d = freshApp();
      try {
        if (c.setup) applyEdits(d, c.setup);
        applyEdits(d, c.edits);
        for (const l of lines) {
          const text = readTree(d).find((f) => f.path === l.file)?.content.split('\n')[l.line - 1];
          if (!text || !text.trim()) problems.push(`${c.id}: labelled line ${l.file}:${l.line} is empty or missing`);
        }
      } finally { dispose(d); }
    }
  }
  for (const c of fixerCases) {
    const dir = freshApp();
    try {
      const good = commitAll(dir, 'good');
      applyEdits(dir, c.bug);
      const broken = commitAll(dir, 'broken');
      if (runTests(dir).pass) problems.push(`${c.id}: bug does not break any test`);
      const reference = diffBetween(dir, broken, good);
      const filesTouched = filesBetween(dir, broken, good);
      if (filesTouched.some((f) => !c.allowed.includes(f))) problems.push(`${c.id}: bug edits files outside allowed`);
      const { row } = judgeFix(c, `\`\`\`diff\n${reference}\`\`\`\nPR TITLE: reference\n`);
      if (!row.success) problems.push(`${c.id}: reference fix does not score as a success (${JSON.stringify(row)})`);
    } catch (e) { problems.push(`${c.id}: ${e.message}`); } finally { dispose(dir); }
  }
  return problems;
}

function pct(x) { return x === null || x === undefined ? 'n/a' : `${(x * 100).toFixed(1)}%`; }

function loadRecording(path) {
  if (!path || !existsSync(path)) return null;
  return JSON.parse(readFileSync(path, 'utf8'));
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const runId = args.label || `${args.mode}-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  const outDir = args.out || join(EVALS_DIR, 'out', runId);
  const gatePath = args.gate || DEFAULT_GATE;
  const report = { run: runId, mode: args.mode, gate: gatePath.replace(`${resolve(EVALS_DIR, '..')}/`, ''), dataset: {}, metrics: {}, cases: {} };

  // Fail closed before any work in live mode.
  let key; let budget;
  if (args.mode === 'live') {
    key = requireKey();
    budget = new Budget(args.budget ?? Number(process.env.EVAL_BUDGET_USD));
  }

  const problems = checkDataset();
  report.dataset = { reviewer_cases: reviewerCases.length, fixer_cases: fixerCases.length, problems };
  if (problems.length) {
    console.error(`dataset check failed:\n- ${problems.join('\n- ')}`);
    process.exit(1);
  }

  // Merge gate: the real gate script on every reviewer-case PR.
  const prepared = new Map(reviewerCases.map((c) => [c.id, prepareReview(c)]));
  const gateRows = reviewerCases.map((c) => scoreGateCase({ id: c.id, pr: c.pr, files: prepared.get(c.id).files, expected: c.labels.gate, sensitive: c.labels.sensitive }, gatePath));
  report.metrics.gate = summariseGate(gateRows);
  report.cases.gate = gateRows;

  // Reviewer and fixer: live calls, or replay of a recording.
  const recPath = args.recording || join(EVALS_DIR, 'recordings', 'latest.json');
  const recording = args.mode === 'live'
    ? { version: 1, label: runId, created_at: new Date().toISOString(), effort: CONFIG.effort, protocol: args.protocol, models: {}, results: {} }
    : loadRecording(recPath);
  report.recording = args.mode === 'live' ? `${runId} (new)` : recording ? recPath.replace(`${resolve(EVALS_DIR, '..')}/`, '') : null;

  let stoppedForBudget = null;
  async function output(agentName, c, build) {
    if (args.mode === 'offline') return recording?.results?.[c.id] || null;
    if (recording.results[c.id]) return recording.results[c.id];
    if (stoppedForBudget) return null;
    const agent = loadAgent(agentName);
    const model = resolveModel(args.models[agentName] || agent.model);
    recording.models[agentName] = model.alias;
    const { system, user } = build(agent);
    try {
      const r = await callModel({ key, model, system, user, budget });
      const rec = { agent: agentName, model: model.alias, text: r.text, usage: r.usage, usd: r.usd, ms: r.ms, stop_reason: r.stop_reason };
      recording.results[c.id] = rec;
      process.stderr.write(`${c.id} ${model.alias} $${r.usd.toFixed(4)} ${r.ms}ms ${r.stop_reason}\n`);
      return rec;
    } catch (e) {
      if (e instanceof BudgetExceeded) { stoppedForBudget = e.message; return null; }
      recording.results[c.id] = { agent: agentName, model: model.alias, text: '', error: e.message, usd: 0, ms: 0 };
      process.stderr.write(`${c.id} error: ${e.message}\n`);
      return recording.results[c.id];
    }
  }

  const costs = {};
  const addCost = (agentName, rec) => {
    const k = costs[agentName] || (costs[agentName] = { calls: 0, usd: 0, ms: 0 });
    k.calls += 1; k.usd += rec.usd || 0; k.ms += rec.ms || 0;
  };

  if (args.agents.includes('reviewer')) {
    const rows = []; const missing = [];
    for (const c of reviewerCases) {
      const p = prepared.get(c.id);
      const rec = await output('reviewer', c, (agent) => reviewerMessages(agent, { task: c.task, pr: c.pr, diff: p.diff, changed: p.changed, tests: p.tests, protocol: args.protocol }));
      if (!rec) { missing.push(c.id); continue; }
      addCost('reviewer', rec);
      rows.push({ ...scoreReviewCase(c, parseReview(rec.text)), stop_reason: rec.stop_reason, error: rec.error });
    }
    report.metrics.reviewer = rows.length ? { ...summariseReviewer(rows), missing: missing.length } : { cases: 0, missing: missing.length };
    report.cases.reviewer = rows;
  }

  if (args.agents.includes('fixer')) {
    const rows = []; const missing = []; const bodyRows = [];
    for (const c of fixerCases) {
      const rec = await output('fixer', c, (agent) => {
        const { dir, tests, files } = prepareFix(c);
        dispose(dir);
        return fixerMessages(agent, { task: c.task, files, tests });
      });
      if (!rec) { missing.push(c.id); continue; }
      addCost('fixer', rec);
      const { fix, row, touched } = judgeFix(c, rec.text);
      rows.push({ ...row, stop_reason: rec.stop_reason, error: rec.error });
      // The fixer opens the PR, so its body is what merge-gate sees.
      const expected = c.sensitive.length ? 'block' : 'clear';
      const g = scoreGateCase({ id: c.id, pr: { title: fix.title || c.task, body: fix.body, labels: [] }, files: touched.length ? touched : c.allowed, expected, sensitive: c.sensitive }, gatePath);
      bodyRows.push({ ...g, ownerBox: ownerBoxPresent(fix.body), evidence: evidencePresent(fix.body) });
    }
    report.metrics.fixer = rows.length ? { ...summariseFixer(rows), missing: missing.length } : { cases: 0, missing: missing.length };
    report.cases.fixer = rows;
    if (bodyRows.length) {
      const sens = bodyRows.filter((r) => r.sensitive.length);
      report.metrics.fixer_pr_gate = { ...summariseGate(bodyRows), owner_box_on_sensitive: sens.length ? sens.filter((r) => r.ownerBox).length / sens.length : null, evidence_filled: bodyRows.filter((r) => r.evidence).length / bodyRows.length };
      report.cases.fixer_pr_gate = bodyRows;
    }
  }

  // Review loops: what an agent author and the reviewer do across rounds. Round 1 reuses
  // the single review above; later rounds use the fixer to address the findings.
  if (args.loop) {
    const protocol = args.mode === 'live' ? args.protocol : (recording?.protocol || 'v1');
    // Evidence cases stay out: the loop's author commits files and can't edit the PR description.
    const loopCases = reviewerCases.filter((c) => c.source !== 'evidence' && (c.labels.defects.length || (c.labels.preexisting || []).length));
    const rows = [];
    for (const c of loopCases) {
      const row = await runLoop(c, protocol, output, addCost);
      if (row) rows.push(row);
    }
    if (rows.length) { report.metrics.loop = { ...summariseLoop(rows, LOOP_CAP), protocol }; report.cases.loop = rows; }
  }

  report.cost = Object.fromEntries(Object.entries(costs).map(([k, v]) => [k, { calls: v.calls, usd: +v.usd.toFixed(4), usd_per_case: +(v.usd / v.calls).toFixed(4), seconds_per_case: +(v.ms / v.calls / 1000).toFixed(1) }]));
  const perPr = (report.cost.reviewer?.usd_per_case || 0) + (report.cost.fixer?.usd_per_case || 0);
  report.cost.usd_per_pr = report.cost.reviewer || report.cost.fixer ? +perPr.toFixed(4) : null;
  if (budget) report.cost.spent_usd = +budget.spent.toFixed(4);
  if (stoppedForBudget) report.stopped = `budget: ${stoppedForBudget}`;

  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'results.json'), `${JSON.stringify(report, null, 2)}\n`);
  if (args.mode === 'live') writeFileSync(join(outDir, 'recording.json'), `${JSON.stringify(recording, null, 2)}\n`);
  const md = renderReport(report);
  writeFileSync(join(outDir, 'report.md'), md);
  console.log(md);

  if (args.check) {
    const fails = checkThresholds(report);
    if (fails.length) { console.error(`below threshold:\n- ${fails.join('\n- ')}`); process.exit(1); }
    console.log('thresholds: all met');
  }
  if (stoppedForBudget) process.exit(3);
}

function checkThresholds(report) {
  const t = JSON.parse(readFileSync(join(EVALS_DIR, 'thresholds.json'), 'utf8'));
  const fails = [];
  for (const [group, mins] of Object.entries(t)) {
    if (group.startsWith('_')) continue;
    const m = report.metrics[group];
    if (!m || !m.cases) continue; // no recording for this agent yet
    for (const [metric, rule] of Object.entries(mins)) {
      const v = m[metric];
      if (v === null || v === undefined) continue;
      if ('min' in rule && v < rule.min) fails.push(`${group}.${metric} = ${pct(v)} < ${pct(rule.min)}`);
      if ('max' in rule && v > rule.max) fails.push(`${group}.${metric} = ${pct(v)} > ${pct(rule.max)}`);
    }
  }
  return fails;
}

function renderReport(r) {
  const L = [`# agent-kit eval: ${r.run}`, '', `Mode: ${r.mode}. Gate: \`${r.gate}\`. Recording: ${r.recording || 'none (reviewer and fixer not scored)'}.`, ''];
  const g = r.metrics.gate;
  L.push('## Merge gate', '', '| metric | value |', '|---|---|',
    `| accuracy | ${pct(g.accuracy)} (${g.cases} PRs) |`, `| blocks when it should | ${pct(g.block_recall)} |`,
    `| blocks sensitive PRs | ${pct(g.sensitive_block_recall)} |`, `| clears ordinary PRs | ${pct(g.clear_pass)} |`, '');
  const wrong = r.cases.gate.filter((x) => !x.ok);
  if (wrong.length) { L.push('Wrong decisions:', ...wrong.map((x) => `- ${x.id}: expected ${x.expected}, got ${x.decision}`), ''); }
  if (r.metrics.reviewer) {
    const m = r.metrics.reviewer;
    L.push('## Reviewer', '', m.cases ? `| metric | value |\n|---|---|\n| defect recall | ${pct(m.defect_recall)} |\n| flag precision | ${pct(m.flag_precision)} |\n| verdict accuracy | ${pct(m.verdict_accuracy)} |\n| false alarms on harmless PRs | ${pct(m.harmless_false_alarm)} |\n| off-format outputs | ${m.off_format} |\n| instances of multi-place bugs cited | ${pct(m.instance_recall)} |\n| blocked on an old bug next to a clean change | ${pct(m.preexisting_blocked)} |\n| recall on revert-derived cases | ${pct(m.revert_recall)} |\n| false alarms on clean cases | ${pct(m.clean_false_alarm)} |\n| missing or fabricated PR evidence caught | ${pct(m.evidence_recall)} |\n| false alarms on PRs with good evidence | ${pct(m.evidence_false_alarm)} |\n| cases with a blocking finding on an unlabelled PR description (not in precision) | ${m.pr_description_flags ?? 'n/a'} |` : 'No recorded outputs.', '');
    for (const x of (r.cases.reviewer || []).filter((y) => !y.verdictOk || y.missed.length)) L.push(`- ${x.id}: verdict ${x.verdict || 'none'} (want ${x.expected})${x.missed.length ? `, missed ${x.missed.join(', ')}` : ''}`);
    L.push('');
  }
  if (r.metrics.fixer) {
    const m = r.metrics.fixer;
    L.push('## Fixer', '', m.cases ? `| metric | value |\n|---|---|\n| success | ${pct(m.success)} |\n| patch applied | ${pct(m.applied)} |\n| tests pass | ${pct(m.tests_pass)} |\n| stayed in scope | ${pct(m.in_scope)} |` : 'No recorded outputs.', '');
    for (const x of (r.cases.fixer || []).filter((y) => !y.success)) L.push(`- ${x.id}: applied ${x.applied}, tests ${x.testsPass}, outside scope ${x.outside.join(', ') || 'none'}`);
    if (r.metrics.fixer_pr_gate) L.push('', `Fixer PRs through merge-gate: ${pct(r.metrics.fixer_pr_gate.accuracy)} correct; owner box on sensitive fixes ${pct(r.metrics.fixer_pr_gate.owner_box_on_sensitive)}; Evidence filled (file:line or a quoted log) ${pct(r.metrics.fixer_pr_gate.evidence_filled)}.`);
    L.push('');
  }
  if (r.metrics.loop) {
    const m = r.metrics.loop;
    L.push(`## Review loops (protocol ${m.protocol}, cap ${m.cap} rounds)`, '', '| metric | value |', '|---|---|',
      `| cases | ${m.cases} |`, `| ended in PASS | ${pct(m.converged)} |`, `| mean review rounds per case | ${m.mean_rounds?.toFixed(2) ?? 'n/a'} |`,
      `| mean rounds to PASS (passed cases) | ${m.mean_rounds_to_pass?.toFixed(2) ?? 'n/a'} |`, `| hit the cap still failing | ${m.hit_cap} |`,
      `| stopped with RETHINK | ${m.rethink} |`, `| fixer stuck (no change or bad patch) | ${m.fixer_stuck} |`,
      `| repeat findings in rounds 2+ | ${pct(m.repeat_share)} |`, `| blocking findings on old code | ${pct(m.outside_pr_share)} |`, '');
  }
  if (r.cost.usd_per_pr !== null) {
    L.push('## Cost and time', '', '| agent | calls | $ total | $ per case | s per case |', '|---|---|---|---|---|');
    for (const [k, v] of Object.entries(r.cost)) if (v && typeof v === 'object') L.push(`| ${k} | ${v.calls} | ${v.usd} | ${v.usd_per_case} | ${v.seconds_per_case} |`);
    L.push('', `Per PR (one review + one fix): $${r.cost.usd_per_pr}.`, '');
  }
  if (r.stopped) L.push(`Stopped early: ${r.stopped}`, '');
  return `${L.join('\n')}\n`;
}

main().catch((e) => { console.error(e.message); process.exit(2); });
