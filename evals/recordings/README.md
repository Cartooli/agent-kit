# Recordings

Raw agent outputs from real `eval-live` runs. `tests/test_evals.sh` replays `latest.json` on every PR, so reviewer and fixer scores are checked for free.

- `2026-12-01-baseline.json`: reviewer (Opus) and fixer (Sonnet) on the original prompts.
- `2026-12-01-fixer-after.json`: fixer only, after the fixer prompt change.
- `latest.json`: what CI replays. It combines the reviewer section of the baseline run with the fixer section of the after run (named in its `sources` field), so each agent is replayed on its current prompt.

A recording comes only from a live run: the `eval-<label>` artifact, or the gzip+base64 block between `BEGIN-RECORDING` and `END-RECORDING` in the job log. Never hand-write or edit outputs. When an agent's prompt changes, re-run that agent live and replace its section of `latest.json` in the same PR.
