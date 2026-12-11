// Runs the real merge-gate script (actions/merge-gate/gate.sh by default) on one PR.
// PR_FILES carries the changed paths; a gate that doesn't read it simply ignores it.
// The owner's approval is a ticked box plus a PR comment quoting the owner's dated words, posted
// before the tick (owner, Dec 3, 2026, batch item 3). A case whose body has a ticked box stands for
// an owner-approved PR, so unless it sets its own `comments`/`bodyEditedAt`, it gets that quote,
// posted before the body's last edit. Cases without a ticked box get no comments.
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { REPO_DIR } from './workspace.mjs';

export const DEFAULT_GATE = join(REPO_DIR, 'actions', 'merge-gate', 'gate.sh');

export const OWNER_QUOTE = [{ body: 'Owner yes (owner, Dec 3, 2026, 8:20 AM ET, Main Hub: "yes, merge it")', created_at: '2026-12-03T13:40:00Z' }];
const EDITED_AFTER_QUOTE = '2026-12-03T13:45:00Z';

export function runGate({ title, body, labels = [], files = [], comments, bodyEditedAt }, gatePath = DEFAULT_GATE) {
  const ticked = /^[ \t]*[-*+][ \t]+\[[xX]\]/m.test(body || '');
  const r = spawnSync('bash', [gatePath], {
    encoding: 'utf8',
    env: {
      ...process.env, PR_TITLE: title, PR_BODY: body, PR_LABELS: JSON.stringify(labels), PR_FILES: files.join('\n'),
      PR_COMMENTS: JSON.stringify(comments ?? (ticked ? OWNER_QUOTE : [])),
      PR_BODY_EDITED_AT: bodyEditedAt ?? EDITED_AFTER_QUOTE,
    },
  });
  const decision = r.status === 0 ? 'clear' : r.status === 1 ? 'block' : `error(${r.status})`;
  return { decision, message: (r.stderr || r.stdout || '').trim().split('\n')[0] };
}
