// owner-wip action entry. Reads this repo's merged PRs (last N days) and open PRs with the
// workflow token, counts waiting owner steps (wip.mjs) and prints a warning over the limit.
// Warning only: every path, errors included, ends with exit code 0.
import fs from 'node:fs';
import { countWaiting, annotations, summaryMd, DEFAULTS } from './wip.mjs';

const env = process.env;
const input = (name, def) => {
  const v = env[`INPUT_${name.replace(/ /g, '_').toUpperCase()}`];
  return v == null || v === '' ? def : v;
};
const num = (v, def) => {
  const n = Number.parseInt(String(v), 10);
  return Number.isFinite(n) && n >= 0 ? n : def;
};
const append = (file, text) => { if (file) { try { fs.appendFileSync(file, text); } catch { /* not fatal */ } } };

const api = (env.GITHUB_API_URL || 'https://api.github.com').replace(/\/$/, '');
const MAX_PAGES = 30;

async function get(path, token) {
  const res = await fetch(`${api}${path}`, {
    headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${token}`, 'x-github-api-version': '2022-11-28', 'user-agent': 'agent-kit-owner-wip' },
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw new Error(`GET ${path.split('?')[0]}: HTTP ${res.status}`);
  return res.json();
}

const slim = (p) => ({
  number: p.number, title: p.title || '', body: p.body || '', labels: (p.labels || []).map((l) => l.name),
  bot: p.user ? p.user.type === 'Bot' : false, createdAt: p.created_at, mergedAt: p.merged_at || null,
});

export async function fetchPrs(repo, token, { windowDays, now = new Date() }) {
  const cutoff = new Date(now.getTime() - windowDays * 864e5).toISOString();
  const prs = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const batch = await get(`/repos/${repo}/pulls?state=closed&sort=updated&direction=desc&per_page=100&page=${page}`, token);
    for (const p of batch) if (p.merged_at && p.merged_at >= cutoff) prs.push(slim(p));
    if (batch.length < 100 || batch[batch.length - 1].updated_at < cutoff) break;
  }
  const open = [];
  for (let page = 1; page <= 5; page++) {
    const batch = await get(`/repos/${repo}/pulls?state=open&per_page=100&page=${page}`, token);
    for (const p of batch) open.push(slim(p));
    if (batch.length < 100) break;
  }
  return { prs, open };
}

export async function run() {
  const repo = input('repo', env.GITHUB_REPOSITORY || '');
  const token = input('github-token', env.GITHUB_TOKEN || '');
  const limit = num(input('limit', DEFAULTS.limit), DEFAULTS.limit);
  const expiryDays = num(input('expiry-days', DEFAULTS.expiryDays), DEFAULTS.expiryDays);
  const windowDays = num(input('window-days', DEFAULTS.windowDays), DEFAULTS.windowDays) || DEFAULTS.windowDays;
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || !token) {
    console.log('::warning title=Owner WIP::owner-wip skipped: no repository or token.');
    return null;
  }
  const { prs, open } = await fetchPrs(repo, token, { windowDays });
  const r = countWaiting({ repo, prs, open }, { limit, expiryDays, windowDays });
  for (const line of annotations(r)) console.log(line);
  for (const s of r.steps.slice(0, 15)) console.log(`  ${s.age ?? '?'}d${s.overdue ? ' (past ' + expiryDays + ' days)' : ''}  #${s.number}  ${s.text.slice(0, 140)}`);
  append(env.GITHUB_STEP_SUMMARY, summaryMd(r, env.GITHUB_SERVER_URL || 'https://github.com'));
  append(env.GITHUB_OUTPUT, `waiting=${r.waiting}\noverdue=${r.overdue}\nover=${r.over}\n`);
  return r;
}

const isMain = process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href;
if (isMain) {
  run()
    .catch((e) => { console.log(`::warning title=Owner WIP::owner-wip could not count owner steps (${String(e && e.message ? e.message : e).slice(0, 200)}). Not blocking.`); })
    .finally(() => { process.exitCode = 0; });
}
