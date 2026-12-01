# Recordings

`latest.json` here is replayed by `tests/test_evals.sh` on every PR, so reviewer and fixer scores are checked for free. It comes only from a real live run: download the `eval-<label>` artifact from the `eval-live` workflow and commit its `recording.json` as `latest.json` in a PR. Never hand-write or edit a recording.

There is no recording yet, so CI currently scores only the dataset checks and merge-gate.
