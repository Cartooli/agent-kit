# Recordings

Raw agent outputs from real `eval-live` runs. `tests/test_evals.sh` replays `latest.json` on every PR, so reviewer and fixer scores are checked for free.

- `2026-12-01-baseline.json`: reviewer (Opus) and fixer (Sonnet) on the original prompts.
- `2026-12-01-fixer-after.json`: fixer only, after the fixer prompt change.
- `2026-12-02-baseline-v1.json`: old reviewer and fixer prompts, review protocol v1, with review loops.
- `2026-12-02-after-v2-first.json`, `2026-12-02-after-v2-second.json`: the first two runs of the new prompts (v2), kept for their misses (see RESULTS.md).
- `2026-12-02-after-v2.json`: the new prompts as merged, protocol v2, with review loops.
- `2026-12-04-evidence-v7-first.json`: first run of the evidence rule (kernel 1.5.0), kept for its loop stall (see RESULTS.md).
- `2026-12-04-evidence-v7.json`: the evidence rule as merged, protocol v2, with review loops; the loop author can rewrite the PR description.
- `latest.json`: what CI replays. From 2026-12-04 it is a copy of `2026-12-04-evidence-v7.json` (reviewer, fixer and loops from one run). From 2026-12-02 to 2026-12-04 it was `2026-12-02-after-v2.json`.
- Until 2026-12-02, `latest.json` combined the reviewer section of the 2026-12-01 baseline with the fixer section of the fixer-after run (named in its `sources` field).

A recording comes only from a live run: the `eval-<label>` artifact, or the gzip+base64 block between `BEGIN-RECORDING` and `END-RECORDING` in the job log. Never hand-write or edit outputs. When an agent's prompt changes, re-run that agent live and replace its section of `latest.json` in the same PR.
