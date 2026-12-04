# Review rules for this repo

The kit's `reviewer` reads this file and follows it over its defaults. Keep it short: every line here changes what an agent author has to fix.

## A finding means
<!-- What counts as a failure here. Keep the ones that apply, add repo-specific ones. -->
- The change does something the task didn't ask for, or misses part of it.
- Build, type-check or tests fail, or a test was weakened or deleted to pass.
- A secret or config gap fails open; a route or action lacks auth or a rate limit.
- A migration can lose data or lock a big table.
- A bug fix or claim with no `## Evidence` (file:line, repro or quoted log), or a citation that doesn't exist or doesn't match the claim.

## Not a finding
- Style, naming, wording and formatting the linters don't catch.
- Old code the change didn't touch: mention it as `[pre-existing]`, never fail on it.
- Suggestions for a different design when this one works and was asked for.

## Skip these paths
<!-- Generated or vendored files, e.g. -->
- `package-lock.json`, `pnpm-lock.yaml`
- `dist/`, `build/`, `*.generated.*`

## Format
- Top line: `PASS` or `FAIL`, with the number of findings, or "no issues".
- One finding per bug class, with every place: `FINDING: path:line - reason; also at path:line`.
- File and line required for each finding, with its evidence.
- Round 2 and later: only the new commits; earlier findings appear once as `still open:`; after round 3, `RETHINK` instead of another round.
