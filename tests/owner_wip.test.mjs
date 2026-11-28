// Tests for actions/owner-wip: the count (wip.mjs) and that the action never fails (main.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { countWaiting, ownerSteps, ownerSection, annotations, summaryMd, windowEnd } from '../actions/owner-wip/wip.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MAIN = path.join(ROOT, 'actions/owner-wip/main.mjs');
const NOW = '2026-11-28T12:00:00Z';
const daysAgo = (d) => new Date(Date.parse(NOW) - d * 864e5).toISOString();
const pr = (number, owner, { title = `feat: thing ${number}`, age = 1, labels = [], bot = false, extra = '' } = {}) => ({
  number, title, labels, bot, createdAt: daysAgo(age + 1), mergedAt: daysAgo(age),
  body: `## Before\nx\n${extra}\n## Needed from the owner\n${owner}\n\n## After merge\n- nothing`,
});
const steps = (n, prefix = 'Set `FOO_KEY_N` in Vercel production') => Array.from({ length: n }, (_, i) => `- [ ] ${prefix.replace('N', i)}`).join('\n');

test('owner section and steps: list items, None, ticked boxes', () => {
  assert.equal(ownerSection('## Notes\nhi'), null);
  assert.deepEqual(ownerSteps(ownerSection('## Needed from the owner\nNone.')), []);
  const s = ownerSteps(ownerSection('### Needed from the owner:\n- [x] Set A_B\n- [ ] Pick the price\n  for Pro\n## Next\n- not this'));
  assert.deepEqual(s.map((x) => [x.text, x.done]), [['Set A_B', true], ['Pick the price for Pro', false]]);
});

test('counts open owner steps and sets aside done, moot and notes', () => {
  const r = countWaiting({ repo: 'o/r', prs: [
    pr(1, '- [ ] Set `STRIPE_WEBHOOK_SECRET` in Vercel production\n- [x] Set `CRON_SECRET` in Vercel'),
    pr(2, '- Review and merge once the preview looks right'),
    pr(3, '- Found that the old endpoint was unused.'),
    pr(4, '- Turn on `BETA_ENABLED` (already done)'),
    pr(5, 'Nothing'),
  ] }, { now: NOW });
  assert.equal(r.waiting, 1);
  assert.equal(r.steps[0].number, 1);
  assert.deepEqual(r.settled, { done: 2, moot: 1, note: 1, kill: 0, keep: 0 });
  assert.equal(r.over, false);
});

test('warns above the limit, not at it; limit is configurable', () => {
  const five = countWaiting({ repo: 'o/r', prs: [pr(1, steps(5))] }, { now: NOW });
  assert.equal(five.waiting, 5);
  assert.equal(five.over, false);
  assert.match(annotations(five)[0], /^::notice /);
  const six = countWaiting({ repo: 'o/r', prs: [pr(1, steps(6))] }, { now: NOW });
  assert.equal(six.over, true);
  assert.match(annotations(six)[0], /^::warning title=Owner WIP over 5::o\/r has 6 owner steps waiting/);
  assert.equal(countWaiting({ repo: 'o/r', prs: [pr(1, steps(6))] }, { now: NOW, limit: 10 }).over, false);
  assert.equal(countWaiting({ repo: 'o/r', prs: [pr(1, steps(1))] }, { now: NOW, limit: 0 }).over, true);
});

test('flags steps past the expiry window even under the limit', () => {
  const r = countWaiting({ repo: 'o/r', prs: [pr(1, steps(1), { age: 31 }), pr(2, steps(1), { age: 29 })] }, { now: NOW });
  assert.equal(r.waiting, 2);
  assert.equal(r.overdue, 1);
  assert.equal(r.steps[0].age, 31);
  const notes = annotations(r);
  assert.equal(notes.length, 1);
  assert.match(notes[0], /^::warning title=Owner steps past 30 days::1 waiting owner step is older than 30 days/);
  assert.equal(countWaiting({ repo: 'o/r', prs: [pr(1, steps(1), { age: 31 })] }, { now: NOW, expiryDays: 45 }).overdue, 0);
  const marked = countWaiting({ repo: 'o/r', prs: [pr(1, '- [ ] Set `PROMO_ENABLED=true` in Vercel (expires 2026-11-20)', { age: 3 })] }, { now: NOW });
  assert.equal(marked.overdue + marked.settled.kill, 1);
});

test('held or gated open PRs count; gate:owner-ok does not', () => {
  const open = [
    { number: 7, title: 'feat: pricing', labels: ['gate:payments'], createdAt: daysAgo(2) },
    { number: 8, title: 'feat: copy', labels: ['Hold'], createdAt: daysAgo(2) },
    { number: 9, title: 'feat: ok', labels: ['gate:owner-ok'], createdAt: daysAgo(2) },
    { number: 10, title: 'feat: plain', labels: [], createdAt: daysAgo(2) },
  ];
  const r = countWaiting({ repo: 'o/r', prs: [pr(1, '- [ ] Pick the plan name')], open }, { now: NOW });
  assert.equal(r.waiting, 3);
  assert.deepEqual(r.steps.filter((s) => s.origin === 'gated-pr').map((s) => s.number).sort(), [7, 8]);
});

test('overtaken steps and dark-on-purpose steps do not wait', () => {
  const reverted = countWaiting({ repo: 'o/r', prs: [pr(1, steps(2), { title: 'feat: x', age: 5 }), pr(2, 'None', { title: 'Revert "feat: x (#1)"', age: 4 })] }, { now: NOW });
  assert.equal(reverted.waiting, 0);
  assert.equal(reverted.settled.kill, 2);
  const parked = countWaiting({ repo: 'o/r', prs: [pr(1, steps(3), { age: 5 }), pr(2, 'None', { title: 'docs: pause the app until spring', age: 1 })] }, { now: NOW });
  assert.equal(parked.waiting, 0);
  const kept = countWaiting({ repo: 'o/r', prs: [pr(1, '- [ ] Keep `WAITLIST_ENABLED` off until launch; it is a fake door')] }, { now: NOW });
  assert.equal(kept.waiting, 0);
  assert.equal(kept.settled.keep, 1);
});

test('window dates resolve to the year after they were written', () => {
  assert.equal(windowEnd('kill date 2026-12-27', NOW), '2026-12-27');
  assert.equal(windowEnd('switch it off by Jan 5', NOW), '2027-01-05');
  assert.equal(windowEnd('no date here', NOW), null);
});

test('summary lists the steps and says it never fails', () => {
  const r = countWaiting({ repo: 'o/r', prs: [pr(12, steps(6), { age: 40 })] }, { now: NOW });
  const md = summaryMd(r);
  assert.match(md, /Owner WIP: 6 steps waiting \(limit 5\)/);
  assert.match(md, /never fails/);
  assert.match(md, /\[#12\]\(https:\/\/github\.com\/o\/r\/pull\/12\)/);
  assert.match(md, /40d ⏰/);
});

// ---------- main.mjs: warning only, exit 0 on every path ----------

function runMain(env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [MAIN], { env: { PATH: process.env.PATH, ...env } });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    child.on('close', (code) => resolve({ code, out }));
  });
}

function server(handler) {
  return new Promise((resolve) => {
    const s = http.createServer(handler);
    s.listen(0, '127.0.0.1', () => resolve({ s, url: `http://127.0.0.1:${s.address().port}` }));
  });
}

test('main: no token exits 0 with a skip warning', async () => {
  const { code, out } = await runMain({ GITHUB_REPOSITORY: 'o/r' });
  assert.equal(code, 0);
  assert.match(out, /owner-wip skipped/);
});

test('main: API unreachable or erroring exits 0 with a warning', async () => {
  const down = await runMain({ GITHUB_REPOSITORY: 'o/r', GITHUB_TOKEN: 't', GITHUB_API_URL: 'http://127.0.0.1:1' });
  assert.equal(down.code, 0);
  assert.match(down.out, /::warning title=Owner WIP::owner-wip could not count owner steps/);
  const { s, url } = await server((req, res) => { res.writeHead(403); res.end('{}'); });
  const denied = await runMain({ GITHUB_REPOSITORY: 'o/r', GITHUB_TOKEN: 't', GITHUB_API_URL: url });
  s.close();
  assert.equal(denied.code, 0);
  assert.match(denied.out, /HTTP 403/);
});

test('main: over the limit warns, writes summary and outputs, exits 0', async () => {
  const merged = Array.from({ length: 7 }, (_, i) => ({
    number: i + 1, title: `feat: step ${i + 1}`, labels: [], user: { type: 'User' },
    created_at: new Date(Date.now() - 3 * 864e5).toISOString(), merged_at: new Date(Date.now() - 2 * 864e5).toISOString(), updated_at: new Date(Date.now() - 2 * 864e5).toISOString(),
    body: `## Needed from the owner\n- [ ] Set \`KEY_${i}_TOKEN\` in Vercel production`,
  }));
  const seen = [];
  const { s, url } = await server((req, res) => {
    seen.push(req.url);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(req.url.includes('state=closed') ? merged : []));
  });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'owner-wip-'));
  const summary = path.join(dir, 'summary.md');
  const output = path.join(dir, 'output.txt');
  const { code, out } = await runMain({ GITHUB_REPOSITORY: 'o/r', GITHUB_TOKEN: 't', GITHUB_API_URL: url, GITHUB_STEP_SUMMARY: summary, GITHUB_OUTPUT: output, INPUT_LIMIT: '5' });
  s.close();
  assert.equal(code, 0);
  assert.match(out, /::warning title=Owner WIP over 5::o\/r has 7 owner steps waiting/);
  assert.match(fs.readFileSync(summary, 'utf8'), /7 steps waiting/);
  assert.match(fs.readFileSync(output, 'utf8'), /waiting=7\noverdue=0\nover=true/);
  assert.ok(seen.some((u) => u.startsWith('/repos/o/r/pulls?state=closed')));
  assert.ok(seen.some((u) => u.startsWith('/repos/o/r/pulls?state=open')));
});
