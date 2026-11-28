#!/usr/bin/env bash
# Runs the owner-wip tests (count rules + warning-only exit) with Node's built-in test runner.
R="$(cd "$(dirname "$0")/.." && pwd)"
command -v node >/dev/null 2>&1 || { echo "FAIL node not found"; exit 1; }
node --test "$R/tests/owner_wip.test.mjs"
