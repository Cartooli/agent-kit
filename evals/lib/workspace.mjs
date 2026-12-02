// Builds throwaway copies of the sample app, applies case edits or agent patches,
// computes diffs and runs the app's tests. No network.
import { cpSync, mkdtempSync, readFileSync, writeFileSync, mkdirSync, rmSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, relative } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const EVALS_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');
export const REPO_DIR = join(EVALS_DIR, '..');
export const APP_DIR = join(EVALS_DIR, 'fixtures', 'app');

const GIT_ID = ['-c', 'user.name=eval-bot', '-c', 'user.email=eval-bot@example.test', '-c', 'commit.gpgsign=false'];

function git(dir, args, input) {
  const r = spawnSync('git', [...GIT_ID, ...args], { cwd: dir, encoding: 'utf8', input });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr || r.stdout}`);
  return r.stdout;
}

// Fresh copy of the app committed as `base`. Caller removes it with dispose().
export function freshApp() {
  const dir = mkdtempSync(join(tmpdir(), 'kit-eval-'));
  cpSync(APP_DIR, dir, { recursive: true });
  git(dir, ['init', '-q', '-b', 'main']);
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', 'base']);
  return dir;
}

export function dispose(dir) {
  if (dir && dir.startsWith(tmpdir())) rmSync(dir, { recursive: true, force: true });
}

export function applyEdits(dir, edits) {
  for (const e of edits) {
    const file = join(dir, e.path);
    if ('content' in e) {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, e.content);
      continue;
    }
    const text = readFileSync(file, 'utf8');
    const at = text.indexOf(e.find);
    if (at < 0 || text.indexOf(e.find, at + 1) >= 0) {
      throw new Error(`edit for ${e.path} must match exactly once: ${JSON.stringify(e.find.slice(0, 60))}`);
    }
    writeFileSync(file, text.slice(0, at) + e.replace + text.slice(at + e.find.length));
  }
}

// Commit the working tree and return the commit id.
export function commitAll(dir, message) {
  git(dir, ['add', '-A', '--force']);
  git(dir, ['commit', '-q', '--allow-empty', '-m', message]);
  return git(dir, ['rev-parse', 'HEAD']).trim();
}

export function diffBetween(dir, from, to) {
  return git(dir, ['diff', '--no-color', from, to]);
}

export function filesBetween(dir, from, to) {
  return git(dir, ['diff', '--name-only', from, to]).split('\n').filter(Boolean);
}

// Files changed in the working tree (tracked or new) relative to `from`.
export function changedSince(dir, from) {
  git(dir, ['add', '-A', '--force']);
  return git(dir, ['diff', '--cached', '--name-only', from]).split('\n').filter(Boolean);
}

export function runTests(dir) {
  const started = Date.now();
  const r = spawnSync(process.execPath, ['--test'], { cwd: dir, encoding: 'utf8', timeout: 60_000 });
  const out = `${r.stdout || ''}${r.stderr || ''}`;
  const lines = out.split('\n');
  return { pass: r.status === 0, output: lines.slice(-40).join('\n'), ms: Date.now() - started };
}

// Apply a unified diff produced by an agent. Returns { ok, error }.
export function applyPatch(dir, patch) {
  if (!patch || !patch.trim()) return { ok: false, error: 'no patch' };
  const text = patch.endsWith('\n') ? patch : `${patch}\n`;
  let error = '';
  for (const extra of [[], ['--recount'], ['--recount', '-p0']]) {
    const r = spawnSync('git', ['apply', '--whitespace=nowarn', ...extra, '-'], { cwd: dir, input: text, encoding: 'utf8' });
    if (r.status === 0) return { ok: true };
    error = (r.stderr || '').trim().slice(0, 400);
  }
  return { ok: false, error };
}

export function readTree(dir, sub) {
  const out = [];
  const walk = (d) => {
    for (const name of readdirSync(d).sort()) {
      if (name === '.git' || name === 'node_modules') continue;
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else out.push({ path: relative(dir, p), content: readFileSync(p, 'utf8') });
    }
  };
  walk(sub ? join(dir, sub) : dir);
  return out;
}

// Write whole files (content null = delete) produced by an agent. Paths are pre-checked by the parser.
export function writeFiles(dir, files) {
  for (const f of files) {
    const file = join(dir, f.path);
    if (!file.startsWith(`${dir}/`)) throw new Error(`path escapes the workspace: ${f.path}`);
    if (f.content === null) rmSync(file, { force: true });
    else { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, f.content); }
  }
}
