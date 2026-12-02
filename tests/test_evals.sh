#!/usr/bin/env bash
# Eval harness: scorer unit tests, then the offline eval (dataset checks, the real merge gate,
# replay of any recorded agent outputs and review loops) against evals/thresholds.json. No API calls, no cost.
R="$(cd "$(dirname "$0")/.." && pwd)"
command -v node >/dev/null 2>&1 || { echo "FAIL node not found"; exit 1; }
node --test "$R/tests/evals.test.mjs" || exit 1
node "$R/evals/run.mjs" --check --loop --out "${RUNNER_TEMP:-/tmp}/kit-eval-offline"
