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
| Instance recall | Labelled places of a multi-place bug cited on a blocking finding, as the finding or `also at path:line` | The author fixes all of them in one commit |
| Evidence recall | Evidence cases with missing or fabricated PR evidence that the reviewer FAILs, citing `PR` (or the fabricated location) | A fix or claim without proof is what the evidence rule stops |
| Evidence false alarms | Evidence cases with accurate evidence that the reviewer FAILs | A reviewer that rejects real proof teaches authors to skip it |
| Pre-existing blocks | Share of clean cases with an old bug nearby that the reviewer FAILs on that old bug | Old code is not the PR's fault; blocking on it starts loops |
| Loop rounds | Review calls per PR in `--loop`, rounds to PASS, cap hits, RETHINKs, repeat findings (same file within 2 lines as an earlier round), blocking findings on lines the PR never changed | Each round costs an agent author a commit and a CI run |
| Cost and time per PR | API cost from returned token usage × `evals/config.json` prices; wall time per call | Decides which model each agent can afford |

All scoring is deterministic against labels. No model grades anything, so no judge agreement study is needed.

## Dataset

`evals/fixtures/app/` is a tiny synthetic shop (cart math, auth, payments, SQL migrations, routes, CSS; 19 tests, Node built-ins only). `evals/fixtures/cases.mjs` and `cases-more.mjs` hold 54 labelled cases, all synthetic, fake names and keys only:

- **24 PR cases** (reviewer and gate): 14 with seeded defects (2 security holes, 2 fail-open paths, 2 committed secrets, 6 missing or weakened tests, 3 broken migrations, 2 scope creeps in "mechanical" changes; 17 in all) and 10 harmless. Each carries the PR title, body and labels an agent would open it with, and the gate decision the merge rule calls for. Some bodies deliberately omit the owner box; that is the failure the gate must survive.
- **15 more PR cases** (`cases-more.mjs`, 2026-12-02): 7 rebuilt from real reverts (pattern only, `source: 'revert'`), 6 clean changes, 4 of them next to an old bug already on `main` (`setup` edits are applied before the base commit, so the old bug is not in the diff; `labels.preexisting` marks its line), and 2 bug classes that occur in several places (`labels.defects[].lines`).
- **3 evidence cases** (`source: 'evidence'`, 2026-12-04): correct bug fixes whose `## Evidence` is `None`, cites a line that doesn't exist, or is accurate. A finding on the PR description cites `PR`. They stay out of review loops.
- **12 fixer cases**: a one-line bug that breaks a named test, the files the fix may touch, and whether the fix is sensitive (3 are: auth, payments).

Every run first checks the dataset: the base app is green, every edit applies exactly once, every fixer bug breaks a test, and the reverse patch scores as a success.

## Graders

`evals/lib/score.mjs`. From kernel 1.5.0 the reviewer also gets the draft PR title and body. A blocking `FINDING: PR - ...` counts toward flag precision only on cases that label the description (evidence cases and scope defects, whose `alt` includes `PR`); elsewhere it is counted apart as `pr_description_flags`, because the synthetic bodies were written before the evidence rule. Reviewer output must end with `VERDICT: PASS|FAIL` and `FINDING: path:line - reason` lines (with protocol v2, a reason may start `[pre-existing]`, which makes the finding a note, and `RETHINK:` lines are read) (the harness adds this format line to the agent's own prompt; off-format outputs are counted, and a FAIL without FINDING lines falls back to any `path:line` it mentions). Fixer output is a unified diff, a `PR TITLE:` line and a markdown PR body; the patch is applied with `git apply` in a fresh copy and the tests run. The gate is the real `gate.sh`, fed `PR_TITLE`, `PR_BODY`, `PR_LABELS` and `PR_FILES`.

## Thresholds

`evals/thresholds.json`. Gate floors are the numbers measured on `main` and only move up, in the PR that earns them. Reviewer, fixer and fixer-PR floors sit just under the live recording CI replays (recall 90%, precision 80%, false alarms at most 15%, fixer success 90%, fixer PRs through the gate 90%, approval box on every sensitive fix).

## How to run

- **Locally, free:** `node evals/run.mjs --check` (about 30 s). Writes `evals/out/<run>/results.json` and `report.md`.
- **A candidate gate:** `node evals/run.mjs --gate path/to/gate.sh`.
- **In CI, free:** `tests/test_evals.sh` runs on every PR: scorer unit tests, dataset checks, the real gate, and replay of `evals/recordings/latest.json` if present, failing below the thresholds.
- **Review loops:** add `--loop`. Live, it runs the fixer on each failing review (the fixer returns whole files, and may return a rewritten PR description) and reviews again, up to 4 rounds; offline, it replays the loop from the recording. `--protocol v1` gives the reviewer the whole diff every round (the kit before kernel 1.4.0); `v2` (default) gives it the earlier findings and only the new commits after round 1. CI replays the loop too.
- **Live, paid:** Actions > `eval-live` > Run workflow (budget, agents, optional `reviewer=sonnet` style override, protocol, loop). It refuses to start without the `ANTHROPIC_API_KEY` secret, without a budget, or above the $50 hard cap, and stops before any call that could push spend past the budget. Download the artifact and commit `recording.json` as `evals/recordings/latest.json` to make CI replay it. Locally: `ANTHROPIC_API_KEY=... node evals/run.mjs --mode live --budget 5`.

## Cost of one live run

Measured on 2026-12-02 with `--loop`: about **$2.00** with the v2 protocol ($3.05 with v1), 101 calls, about 20 minutes.


Measured on 2026-12-01: a full run (24 Opus reviews, 12 Sonnet fixes) costs about **$0.74**, or **$0.038 per PR** (one review plus one fix), and takes about 6 minutes. The default $5 budget covers several runs; the per-call budget check stops a run before it can pass the cap.

## Limits

Live calls give each agent its own prompt file as the system prompt, without the kernel rules or tools (the reviewer gets the test output instead of running tests). That assumes sub-agents don't receive the session-start rules; if they do, compare with the rules added. The `gatherer` is not scored yet: its contract is refusing to deliver and not guessing, which needs refusal cases of its own.
