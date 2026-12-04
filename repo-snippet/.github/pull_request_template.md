## Before:
<!-- What a user or operator saw before this change. One short paragraph. -->

## After:
<!-- What they see now. One short paragraph. -->

## How
<!-- One short paragraph: the approach, and anything a reviewer should look at first. -->

## Evidence
<!-- For a bug fix, security claim, root cause or summary: file:line references, steps that reproduce it,
     or real log/command output quoted (not paraphrased). The reviewer opens every cited line.
     Write None when this PR fixes or claims nothing (a feature, copy, style). Never invent a citation. -->
None

## How I verified
<!-- Commands run with the last lines of real output (lint, typecheck, test, build),
     the preview URL and what you clicked there. List anything you could not verify, and why.
     Repos running proof-gate hold the PR until each claim has a proof block like this
     (all four keys, real values; "observed: not run" does not count):
     ```proof
     claim: the importer skips rows with no price
     ran: npm test -- importer
     input: commit 1a2b3c4
     observed: Tests: 9 passed, 0 failed
     ``` -->

## Needed from the owner
<!-- merge-gate blocks the merge until every line here is a ticked box, or the section says None.
     One "- [ ]" per thing the owner must do BEFORE merge: a decision, a value, an env var, a setting.
     Example: - [ ] Set STRIPE_WEBHOOK_SECRET in the Vercel project's Production env -->
None

## After merge
<!-- Steps that happen after the merge (turn on a flag, watch a cron). Not gated. -->
