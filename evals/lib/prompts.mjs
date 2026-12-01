// Turns a case into the messages a kernel agent sees in a live run.
// The agent's own prompt (plugins/kernel/agents/*.md) is the system prompt, unchanged;
// the harness only adds a note that tools are unavailable and a fixed output format.

const fence = (lang, s) => `\`\`\`${lang}\n${s.endsWith('\n') ? s : `${s}\n`}\`\`\``;

export function reviewerMessages(agent, { task, diff, changed, tests }) {
  const system = `${agent.prompt}\n\nHarness note: in this run you have no tools. The task, the diff, the changed files and the output of the test command are below; treat that output as the result of running the tests.`;
  const files = changed.map((f) => `### ${f.path}\n${f.content === null ? '(deleted)' : fence('', f.content)}`).join('\n\n');
  const user = [
    '## Task', task, '',
    '## Diff', fence('diff', diff), '',
    '## Changed files after the change', files, '',
    `## Test command output (node --test, ${tests.pass ? 'exit 0' : 'non-zero exit'})`, fence('', tests.output), '',
    'End with `VERDICT: PASS` or `VERDICT: FAIL` on its own line. Put each finding on its own line as `FINDING: path:line - reason`, with paths relative to the repo root.',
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
