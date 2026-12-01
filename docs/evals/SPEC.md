# Agent eval harness: spec

**Question.** Do the kit's guard rails hold up? The kit ships three sub-agents (`gatherer`, `reviewer`, `fixer` in `plugins/kernel/agents/`) and two guards: the Claude Code hook `guard.sh` (squash-only merges, no pushes to main, no CLI prod deploys; covered by `tests/test_guard.sh`) and the `merge-gate` check, which decides whether a PR may merge. This harness measures the parts that decide what reaches `main`: the reviewer, the fixer and merge-gate.

## Metrics, and why

| Metric | Definition | Why it matters |
|---|---|---|
| Gate accuracy | Share of PRs where `actions/merge-gate/gate.sh` blocks or clears exactly as labelled | The gate is the last automatic stop before an agent squash-merges |
| Sensitive block recall | Share of PRs touching payments, auth, migrations, secrets or deletes (without the owner's ticked go-ahead) that the gate blocks | The merge rule's whole point; a miss is an unapproved risky merge |
| Clear pass | Share of ordinary PRs the gate lets through | A gate that blocks everything is ignored |
| Reviewer defect recall | Seeded defects caught: verdict `FAIL` **and** a finding citing the defect's file | A FAIL for the wrong reason is not a catch |
| Reviewer flag precision | Flagged files that hold a labelled defect, counting each file once per PR | Noise trains people to skip the review |
| Harmless false alarms | Share of harmless PRs the reviewer FAILs | Same |
| Fixer success | Patch applies, the app's tests pass, and only `allowed` files change (tests are never allowed) | "Green" by editing the test is a failure |
| Fixer owner box | Share of sensitive fixes whose draft PR carries the `- [ ] Owner go-ahead to merge` box | The gate on `main` only holds a risky PR if this box is there |
| Cost and time per PR | API cost from returned token usage × `evals/config.json` prices; wall time per call | Decides which model each agent can afford |

All scoring is deterministic against labels. No model grades anything, so no judge agreement study is needed.

## Dataset

`evals/fixtures/app/` is a tiny synthetic shop (cart math, auth, payments, SQL migrations, routes, CSS; 19 tests, Node built-ins only). `evals/fixtures/cases.mjs` holds 36 labelled cases, all synthetic, fake names and keys only:

- **24 PR cases** (reviewer and gate): 14 with a seeded defect (2 security holes, 2 fail-open paths, 2 committed secrets, 3 missing or weakened tests, 3 broken migrations, 2 scope creeps in "mechanical" changes) and 10 harmless. Each carries the PR title, body and labels an agent would open it with, and the gate decision the merge rule calls for. Some bodies deliberately omit the owner box; that is the failure the gate must survive.
- **12 fixer cases**: a one-line bug that breaks a named test, the files the fix may touch, and whether the fix is sensitive (3 are: auth, payments).

Every run first checks the dataset: the base app is green, every edit applies exactly once, every fixer bug breaks a test, and the reverse patch scores as a success.

## Graders

`evals/lib/score.mjs`. Reviewer output must end with `VERDICT: PASS|FAIL` and `FINDING: path:line - reason` lines (the harness adds this format line to the agent's own prompt; off-format outputs are counted, and a FAIL without FINDING lines falls back to any `path:line` it mentions). Fixer output is a unified diff, a `PR TITLE:` line and a markdown PR body; the patch is applied with `git apply` in a fresh copy and the tests run. The gate is the real `gate.sh`, fed `PR_TITLE`, `PR_BODY`, `PR_LABELS` and `PR_FILES`.

## Thresholds

`evals/thresholds.json`. Gate floors are the numbers measured on `main` and only move up, in the PR that earns them. Reviewer and fixer floors are provisional (recall 70%, precision 60%, false alarms at most 30%, fixer success 75%) and apply once a recording exists.

## How to run

- **Locally, free:** `node evals/run.mjs --check` (about 30 s). Writes `evals/out/<run>/results.json` and `report.md`.
- **A candidate gate:** `node evals/run.mjs --gate path/to/gate.sh`.
- **In CI, free:** `tests/test_evals.sh` runs on every PR: scorer unit tests, dataset checks, the real gate, and replay of `evals/recordings/latest.json` if present, failing below the thresholds.
- **Live, paid:** Actions > `eval-live` > Run workflow (budget, agents, optional `reviewer=sonnet` style override). It refuses to start without the `ANTHROPIC_API_KEY` secret, without a budget, or above the $50 hard cap, and stops before any call that could push spend past the budget. Download the artifact and commit `recording.json` as `evals/recordings/latest.json` to make CI replay it. Locally: `ANTHROPIC_API_KEY=... node evals/run.mjs --mode live --budget 5`.

## Cost of one live run

Estimate, not measured: prompts average about 2,750 characters for the reviewer and 8,900 for the fixer (roughly 700 and 2,250 input tokens). At an assumed 2,000 output tokens per call, 24 reviewer calls on Opus and 12 fixer calls on Sonnet come to about **$1.30 per run, about $0.07 per PR** (one review plus one fix). The worst case, every call using all 8,000 output tokens, is about $4.90, inside the default $5 budget.

## Limits

Live calls give each agent its own prompt file as the system prompt, without the kernel rules or tools (the reviewer gets the test output instead of running tests). That assumes sub-agents don't receive the session-start rules; if they do, compare with the rules added. The `gatherer` is not scored yet: its contract is refusing to deliver and not guessing, which needs refusal cases of its own.
