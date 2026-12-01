// Runs the real merge-gate script (actions/merge-gate/gate.sh by default) on one PR.
// PR_FILES carries the changed paths; a gate that doesn't read it simply ignores it.
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { REPO_DIR } from './workspace.mjs';

export const DEFAULT_GATE = join(REPO_DIR, 'actions', 'merge-gate', 'gate.sh');

export function runGate({ title, body, labels = [], files = [] }, gatePath = DEFAULT_GATE) {
  const r = spawnSync('bash', [gatePath], {
    encoding: 'utf8',
    env: { ...process.env, PR_TITLE: title, PR_BODY: body, PR_LABELS: JSON.stringify(labels), PR_FILES: files.join('\n') },
  });
  const decision = r.status === 0 ? 'clear' : r.status === 1 ? 'block' : `error(${r.status})`;
  return { decision, message: (r.stderr || r.stdout || '').trim().split('\n')[0] };
}
