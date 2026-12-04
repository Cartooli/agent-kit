#!/usr/bin/env bash
# Checks that the canary-first sweep rule is in both places agents read it. Exit non-zero if any expectation fails.
R="$(cd "$(dirname "$0")/.." && pwd)"
fail=0
ok(){ echo "ok   $1"; }
bad(){ echo "FAIL $1"; fail=1; }
check(){ name=$1; shift; if "$@" >/dev/null 2>&1; then ok "$name"; else bad "$name"; fi; }

K="$R/plugins/kernel/kernel.md"
S="$R/repo-snippet/SHIPPING.md"

# Kernel (local sessions): one line, canary first, live check, frozen-decision exception.
check "kernel.md has the sweeps rule"          grep -q '^- Sweeps: .*canary.*checked live' "$K"
check "kernel.md sweeps rule is one line"      test "$(grep -c '^- Sweeps:' "$K")" -eq 1
check "kernel.md names the outside-target case" grep -q 'fixed outside target' "$K"
check "kernel.md names the frozen-decision case" grep -q 'until that decision is frozen' "$K"

# Shipping section (cloud sessions).
check "SHIPPING.md has the Sweeps section"     grep -q '^\*\*Sweeps' "$S"
check "SHIPPING.md canary checked live"        grep -q 'canary repo first' "$S"
check "SHIPPING.md fan-out links the canary"   grep -q 'links the canary PR' "$S"
check "SHIPPING.md marker is v7"               grep -q 'shipping section v7' "$S"

# Owner WIP rule in both places.
check "kernel.md has the owner WIP rule"       grep -q '^- Owner WIP limit: .*owner-wip' "$K"
check "SHIPPING.md has the owner WIP rule"     grep -q '^- Owner WIP limit: .*owner-wip' "$S"
check "kernel.md has the review-round rule"     grep -q '^- Review rounds: .*Stop after round 3' "$K"
check "SHIPPING.md has the review-round rules"  grep -q 'Stop after round 3' "$S"
check "kernel.md has the owner merge-record rule" grep -q '^- Merge records: .*Claude Code threads included.*`merged by the owner`' "$K"
check "kernel.md merge-record rule is one line" test "$(grep -c '^- Merge records:' "$K")" -eq 1
check "reviewer marks old code pre-existing"    grep -q 'pre-existing' "$R/plugins/kernel/agents/reviewer.md"

# Evidence rule in every place agents read it, and in the PR template the reviewer checks.
check "kernel.md has the evidence rule"         grep -q '^- Evidence: .*file:line references.*## Evidence' "$K"
check "SHIPPING.md has the Evidence section"    grep -q '^\*\*Evidence' "$S"
check "PR template has an Evidence section"     grep -q '^## Evidence' "$R/repo-snippet/.github/pull_request_template.md"
check "reviewer checks cited lines"             grep -q 'fabricated citation' "$R/plugins/kernel/agents/reviewer.md"
check "fixer fills Evidence"                    grep -q '## Evidence' "$R/plugins/kernel/agents/fixer.md"

exit $fail
