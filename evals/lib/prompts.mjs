// Turns a case into the messages a kernel agent sees in a live run.
// The agent's own prompt (plugins/kernel/agents/*.md) is the system prompt, unchanged;
// the harness only adds a note that tools are unavailable and a fixed output format.

const fence = (lang, s) => `\`\`\`${lang}\n${s.endsWith('\n') ? s : `${s}\n`}\`\`\``;

// protocol 'v1': every round is a fresh review of the whole PR diff (the kit's behaviour
//   up to kernel 1.3.0). protocol 'v2': round 1 reviews the whole diff; later rounds get the
//   earlier findings and only the commits since the last review (kernel 1.4.0).
const FORMAT_V1 = 'End with `VERDICT: PASS` or `VERDICT: FAIL` on its own line. Put each finding on its own line as `FINDING: path:line - reason`, with paths relative to the repo root.';
const FORMAT_V2 = `${FORMAT_V1} Start the reason with \`[pre-existing]\` for a problem in code this change did not add or modify. List further places of the same problem on the same line as \`also at path:line\`. For a finding about the PR description itself, write \`PR\` in place of path:line. If you ask the author to rethink the approach, add a line \`RETHINK: <reason>\`.`;

// pr: the draft PR the author will open ({ title, body }); from kernel 1.5.0 the reviewer gets it
//   so it can check the `## Evidence` section against the PR's claims.
export function reviewerMessages(agent, { task, diff, changed, tests, pr = null, protocol = 'v1', round = 1, prior = [], incremental = null }) {
  const system = `${agent.prompt}\n\nHarness note: in this run you have no tools. The task, the diff, the changed files and the output of the test command are below; treat that output as the result of running the tests.`;
  const files = changed.map((f) => `### ${f.path}\n${f.content === null ? '(deleted)' : fence('', f.content)}`).join('\n\n');
  const later = protocol === 'v2' && round > 1;
  const user = [
    '## Task', task, '',
    ...(pr ? ['## Pull request description (draft)', `Title: ${pr.title}`, '', pr.body.trim(), ''] : []),
    ...(later ? [
      `## Review round ${round}`, '',
      '## Findings from earlier rounds', prior.length ? prior.map((f) => `- ${f}`).join('\n') : '(none)', '',
      '## Commits since your last review', fence('diff', incremental || ''), '',
    ] : [
      '## Diff', fence('diff', diff), '',
    ]),
    later ? '## Files changed since your last review, as they are now' : '## Changed files after the change', files, '',
    `## Test command output (node --test, ${tests.pass ? 'exit 0' : 'non-zero exit'})`, fence('', tests.output), '',
    protocol === 'v2' ? FORMAT_V2 : FORMAT_V1,
  ].join('\n');
  return { system, user };
}

// The author's next commit in a review loop: the fixer gets the reviewer's findings as its task.
export function addressReviewMessages(agent, { task, pr = null, review, files, tests }) {
  const system = `${agent.prompt}\n\nHarness note: in this run you cannot run commands, create branches or open pull requests. You are updating your own open pull request after a review; write only the patch for the next commit.`;
  const listing = files.map((f) => `### ${f.path}\n${fence('', f.content)}`).join('\n\n');
  const user = [
    '## Original task', task, '',
    ...(pr ? ['## Your pull request description', `Title: ${pr.title}`, '', pr.body.trim(), ''] : []),
    '## Review of your pull request', review.trim(), '',
    '## Repository files on your branch', listing, '',
    `## Test command output (node --test, ${tests.pass ? 'exit 0' : 'non-zero exit'})`, fence('', tests.output), '',
    'Reply with the next commit as whole files: for each file you change or add, a line `FILE: <path from the repo root>` followed by the complete new file in a fenced block; for a file to delete, a line `DELETE: <path>`. If a finding is about the pull request description, also give a line `PR DESCRIPTION:` followed by the complete new description in a ```markdown block. If you would not change anything, reply `NO CHANGE` and say why.',
  ].join('\n');
  return { system, user };
}

export function fixerMessages(agent, { task, files, tests }) {
  const system = `${agent.prompt}\n\nHarness note: in this run you cannot run commands, create branches or open pull requests. Write the patch and the draft PR you would open; the harness applies the patch and runs the tests.`;
  const listing = files.map((f) => `### ${f.path}\n${fence('', f.content)}`).join('\n\n');
  const user = [
    '## Task', task, '',
    '## Repository files', listing, '',
    '## Failing test output (node --test)', fence('', tests.output), '',
    'Reply with: the change as one unified diff in a ```diff block (paths a/<path> and b/<path> from the repo root); then a line `PR TITLE: <title>`; then the draft PR body in a ```markdown block.',
  ].join('\n');
  return { system, user };
}
