#!/usr/bin/env bash
# Runs actions/merge-gate/gate.sh against known PR shapes. Exit non-zero if any expectation fails.
G="$(cd "$(dirname "$0")/.." && pwd)/actions/merge-gate/gate.sh"
fail=0
# t WANT NAME TITLE BODY [LABELS]
t(){ want=$1 name=$2
  PR_TITLE=$3 PR_BODY=$4 PR_LABELS=${5:-[]} PR_COMMENTS=${C:-[]} PR_BODY_EDITED_AT=${E-} REPO_PAUSED=${P-} "$G" >/dev/null 2>&1; rc=$?
  got=$([ $rc -eq 0 ] && echo clear || { [ $rc -eq 1 ] && echo block || echo "error($rc)"; })
  [ "$got" = "$want" ] && echo "ok   $want  $name" || { echo "FAIL want=$want got=$got  $name"; fail=1; }; }

NL=$'\n'
# Owner-quote fixtures: a dated owner quote posted at 13:40Z; the body was last edited after it (LATE)
# or before it (EARLY).
QC='[{"body":"Owner yes (owner, Dec 3, 2026, 8:20 AM ET, Main Hub card t739s7294: \"Yes, merge #5\")","created_at":"2026-12-03T13:40:00Z"}]'
LATE=2026-12-03T13:45:00Z
EARLY=2026-12-03T13:30:00Z
t clear "plain PR"                    "fix: typo" "## Before:${NL}x${NL}## After:${NL}y"
t block "hold label"                  "fix: typo" "" '["Hold"]'
t block "do not merge in body"        "feat: x"   "Please DO NOT MERGE yet"
t block "needs owner yes in title"    "Needs owner yes: price change" ""
t block "gate: prefix in title"       "gate: pricing decision" ""
t clear "merge-gate: in title"         "Shared merge-gate: block merges" ""
t block "gate: mid-body"              "x" "Status is (gate: pending)"
t block "HOLD title token"            "HOLD: pricing" ""
t clear "hold inside a word"          "fix: household filter" ""
t clear "hold in body sentence"       "fix: x" "we hold the lock briefly"
t block "unchecked before-merge box"  "x" "## Before merge${NL}- [ ] set env"
t clear "checked before-merge box"    "x" "## Before merge${NL}- [x] set env"
t block "needed: plain bullet"        "x" "## Needed from the owner${NL}- Spanish transcript check"
t block "needed: sentence"            "x" "## Needed from the owner${NL}Set DATABASE_URL in Production first."
t block "needed: unchecked box"       "x" "## Needed from the owner${NL}- [ ] Set DATABASE_URL in Production"
t block "needed: all ticked, no quote"          "x" "## Needed from the owner${NL}- [x] Set DATABASE_URL${NL}* [X] Pick the price"
t block "needed: one of two open"     "x" "## Needed from the owner${NL}- [x] Set DATABASE_URL${NL}- [ ] Pick the price"
t clear "needed: None"                "x" "## Needed from the owner${NL}None."
t clear "needed: - Nothing"           "x" "## Needed from the owner${NL}- Nothing"
t clear "needed: empty then next"     "x" "## Needed from the owner${NL}${NL}## After merge${NL}- turn the flag on"
t clear "after merge is not gated"    "x" "## After merge${NL}- Set FLAG=true in Production"
t clear "template comment ignored"    "x" "## Needed from the owner${NL}<!-- list blockers as - [ ] items -->${NL}None"
C=$QC E=$LATE t clear "multi-line comment ignored"  "x" "## Needed from the owner${NL}<!--${NL}- [ ] example${NL}-->${NL}- [x] done"
t block "### heading level counts"    "x" "### Needed from the owner:${NL}- approve the copy"
C=$QC E=$LATE t clear "section ends at next heading" "x" "## Needed from the owner${NL}- [x] ok${NL}## Notes${NL}- informational"
C=$QC E=$LATE t clear "CRLF body"                   "x" "## Needed from the owner"$'\r\n'"- [x] ok"$'\r\n'
t block "open item, no override"      "x" "## Needed from the owner${NL}- open"
t error\(3\) "bad labels json"        "x" "" 'not-json'

# Sensitive paths (PR_FILES): blocked until the owner ticks the go-ahead box.
# tf WANT NAME FILES BODY
tf(){ want=$1 name=$2
  PR_TITLE="x" PR_BODY=$4 PR_LABELS='[]' PR_FILES=$3 PR_COMMENTS=${C:-[]} PR_BODY_EDITED_AT=${E-} "$G" >/dev/null 2>&1; rc=$?
  got=$([ $rc -eq 0 ] && echo clear || { [ $rc -eq 1 ] && echo block || echo "error($rc)"; })
  [ "$got" = "$want" ] && echo "ok   $want  $name" || { echo "FAIL want=$want got=$got  $name"; fail=1; }; }
OPEN="## Needed from the owner${NL}- [ ] Owner go-ahead to merge (touches payments)"
TICKED="## Needed from the owner${NL}- [x] Owner go-ahead to merge (touches payments)"
tf clear "ordinary files, None"          "src/cart.js${NL}test/cart.test.js" "## Needed from the owner${NL}None"
tf block "payments path, None"           "src/payments/charge.js" "## Needed from the owner${NL}None"
tf block "payments path, no section"     "src/payments/charge.js" "## After:${NL}x"
tf block "payments path, open box"       "src/payments/charge.js" "$OPEN"
tf block "payments path, ticked box, no quote"     "src/payments/charge.js" "$TICKED"
tf block "migration .sql"                "db/migrations/002_x.sql" "None"
tf block "env file"                      ".env.production" "None"
tf block "auth.ts"                       "app/lib/auth.ts" "None"
tf block "stripe webhook route"          "app/api/webhooks/stripe/route.ts" "None"
tf block "privacy page"                  "app/privacy/page.tsx" "None"
tf clear "author.js is not auth"         "src/author.js" "None"
tf block "other ticked box doesn't count" "src/payments/charge.js" "## Needed from the owner${NL}- [x] Set PAYMENTS_KEY"
tf block "go-ahead outside the section"  "src/payments/charge.js" "## Notes${NL}- [x] Owner go-ahead to merge"
tf clear "no PR_FILES: old behaviour"    "" "None"

# Merge breaker (BREAKER): tripped or unreadable holds every PR until the go-ahead box is ticked.
# tb WANT NAME BREAKER BODY
tb(){ want=$1 name=$2
  PR_TITLE="x" PR_BODY=$4 PR_LABELS='[]' PR_FILES="src/cart.js" BREAKER=$3 PR_COMMENTS=${C:-[]} PR_BODY_EDITED_AT=${E-} "$G" >/dev/null 2>&1; rc=$?
  got=$([ $rc -eq 0 ] && echo clear || { [ $rc -eq 1 ] && echo block || echo "error($rc)"; })
  [ "$got" = "$want" ] && echo "ok   $want  $name" || { echo "FAIL want=$want got=$got  $name"; fail=1; }; }
BOPEN="## Needed from the owner${NL}- [ ] Owner go-ahead to merge (merge breaker tripped)"
BTICKED="## Needed from the owner${NL}- [x] Owner go-ahead to merge (merge breaker tripped)"
tb clear "breaker open"                  "open" "None"
tb clear "breaker unset: old behaviour"  "" "None"
tb block "breaker tripped, None"         "tripped" "## Needed from the owner${NL}None"
tb block "breaker tripped, open box"     "tripped" "$BOPEN"
tb block "breaker tripped, ticked box, no quote"   "tripped" "$BTICKED"
C=$QC E=$LATE tb clear "breaker tripped, ticked box after quote"   "tripped" "$BTICKED"
tb block "breaker unreadable fails closed" "unreadable" "None"
tb block "breaker unreadable, ticked box, no quote" "unreadable" "$BTICKED"

# Owner quote (owner, Dec 3, 2026, batch item 3): red-tier and owner-gated PRs need a comment
# quoting the owner's dated words, and a ticked owner box counts only if ticked after it.
# tq WANT NAME FILES BODY LABELS COMMENTS EDITED_AT
tq(){ want=$1 name=$2
  PR_TITLE="x" PR_BODY=$4 PR_LABELS=${5:-[]} PR_FILES=$3 PR_COMMENTS=${6:-[]} PR_BODY_EDITED_AT=${7-} "$G" >/dev/null 2>&1; rc=$?
  got=$([ $rc -eq 0 ] && echo clear || { [ $rc -eq 1 ] && echo block || echo "error($rc)"; })
  [ "$got" = "$want" ] && echo "ok   $want  $name" || { echo "FAIL want=$want got=$got  $name"; fail=1; }; }
cm(){ jq -cn --arg b "$1" --arg t "${2:-2026-12-03T13:40:00Z}" '[{body:$b, created_at:$t}]'; }
RTICK="## Needed from the owner${NL}- [x] Owner go-ahead to merge (red tier)"
ROPEN="## Needed from the owner${NL}- [ ] Owner go-ahead to merge (red tier)"
tq clear "payments, ticked after quote"        "src/payments/charge.js" "$TICKED" '[]' "$QC" "$LATE"
tq block "payments, ticked before quote"       "src/payments/charge.js" "$TICKED" '[]' "$QC" "$EARLY"
tq block "payments, ticked, no edit time"      "src/payments/charge.js" "$TICKED" '[]' "$QC" ""
tq block "payments, quote but box open"        "src/payments/charge.js" "$OPEN"   '[]' "$QC" "$LATE"
tq block "quote alone never clears"            "src/payments/charge.js" "## Needed from the owner${NL}None" '[]' "$QC" "$LATE"
tq clear "ordinary PR needs no quote"          "src/cart.js" "## Needed from the owner${NL}None" '[]' '[]' ""
tq block "CLAUDE.md is red tier"               "CLAUDE.md" "None" '[]' "$QC" "$LATE"
tq block "CLAUDE.md, ticked, no quote"         "CLAUDE.md" "$RTICK" '[]' '[]' "$LATE"
tq clear "CLAUDE.md, ticked after quote"       "CLAUDE.md" "$RTICK" '[]' "$QC" "$LATE"
tq block "AGENTS.md in a subdir"               "docs/AGENTS.md" "$ROPEN" '[]' "$QC" "$LATE"
tq block "merge-gate.yml is red tier"          ".github/workflows/merge-gate.yml" "None" '[]' "$QC" "$LATE"
tq block "pricing page is red tier"            "app/pricing/page.tsx" "None" '[]' "$QC" "$LATE"
tq block "red-tier label"                      "src/cart.js" "None" '["Red-Tier"]' "$QC" "$LATE"
tq block "legal label needs the box"           "src/cart.js" "None" '["legal"]' "$QC" "$LATE"
tq clear "red label, ticked after quote"       "src/cart.js" "$RTICK" '["red"]' "$QC" "$LATE"
tq block "any ticked owner box needs a quote"  "src/cart.js" "## Needed from the owner${NL}- [x] Set DATABASE_URL" '[]' '[]' "$LATE"
tq clear "ticked owner box after quote"        "src/cart.js" "## Needed from the owner${NL}- [x] Set DATABASE_URL" '[]' "$QC" "$LATE"
tq clear "ISO date and curly quotes"           "src/payments/charge.js" "$TICKED" '[]' "$(cm 'owner 2026-12-03: “yes, merge it”')" "$LATE"
tq clear "blockquote counts"                   "src/payments/charge.js" "$TICKED" '[]' "$(cm "Owner, Dec 3, 2026, Main Hub:${NL}> yes, merge it")" "$LATE"
tq block "quote without a date"                "src/payments/charge.js" "$TICKED" '[]' "$(cm 'owner said "yes, merge it"')" "$LATE"
tq block "date without a quote"                "src/payments/charge.js" "$TICKED" '[]' "$(cm 'owner approved on Dec 3, 2026')" "$LATE"
tq block "dated quote that never says owner"   "src/payments/charge.js" "$TICKED" '[]' "$(cm 'Dec 3, 2026: "yes, merge it"')" "$LATE"
tq block "parts split across two comments"     "src/payments/charge.js" "$TICKED" '[]' '[{"body":"owner, Dec 3, 2026","created_at":"2026-12-03T13:40:00Z"},{"body":"\"yes, merge it\"","created_at":"2026-12-03T13:41:00Z"}]' "$LATE"
tq clear "one early quote is enough"           "src/payments/charge.js" "$TICKED" '[]' '[{"body":"chatter","created_at":"2026-12-03T13:00:00Z"},{"body":"owner, Dec 3, 2026: \"yes\"","created_at":"2026-12-03T13:20:00Z"},{"body":"owner, Dec 3, 2026: \"again\"","created_at":"2026-12-03T13:50:00Z"}]' "$LATE"
tq error\(3\) "bad comments json"              "src/cart.js" "None" '[]' 'not-json' ""

# Paused repos (owner, Dec 3, 2026, batch item 4): only security, legal or deps PRs pass.
# tp WANT NAME PAUSED LABELS
tp(){ want=$1 name=$2
  PR_TITLE="x" PR_BODY="## Needed from the owner${NL}None" PR_LABELS=$4 PR_FILES="src/cart.js" REPO_PAUSED=$3 "$G" >/dev/null 2>&1; rc=$?
  got=$([ $rc -eq 0 ] && echo clear || { [ $rc -eq 1 ] && echo block || echo "error($rc)"; })
  [ "$got" = "$want" ] && echo "ok   $want  $name" || { echo "FAIL want=$want got=$got  $name"; fail=1; }; }
tp clear "not paused, no label"          "false" '[]'
tp clear "paused unset, no label"        ""      '[]'
tp block "paused, no label"              "true"  '[]'
tp block "paused, other label"           "true"  '["enhancement"]'
tp clear "paused, security"              "true"  '["Security"]'
tp clear "paused, deps"                  "true"  '["deps"]'
tp clear "paused, dependabot label"      "true"  '["dependencies","javascript"]'
tp block "paused, legal still red tier"  "true"  '["legal"]'

# read-breaker.sh: the state a gate uses now; a hand override wins until it expires.
RB="$(dirname "$G")/read-breaker.sh"
tmp=$(mktemp -d)
rb(){ want=$1 name=$2 json=$3 now=${4:-2026-12-05T00:00:00Z}
  printf '%s' "$json" > "$tmp/b.json"
  got=$(BREAKER_FILE="$tmp/b.json" BREAKER_NOW=$now bash "$RB")
  [ "$got" = "$want" ] && echo "ok   $want  read-breaker: $name" || { echo "FAIL want=$want got=$got  read-breaker: $name"; fail=1; }; }
rb open       "open"                   '{"schema":"merge-breaker/1","state":"open"}'
rb tripped    "tripped"                '{"schema":"merge-breaker/1","state":"tripped"}'
rb open       "override open in force" '{"state":"tripped","override":{"state":"open","until":"2026-12-10T00:00:00Z"}}'
rb tripped    "override expired"       '{"state":"tripped","override":{"state":"open","until":"2026-12-10T00:00:00Z"}}' 2026-12-11T00:00:00Z
rb tripped    "override trip, no end"  '{"state":"open","override":{"state":"tripped"}}'
rb unreadable "bad state"              '{"state":"maybe"}'
rb unreadable "not json"               '<html>404</html>'
got=$(BREAKER_FILE="$tmp/missing.json" bash "$RB"); [ "$got" = unreadable ] && echo "ok   unreadable  read-breaker: missing file" || { echo "FAIL read-breaker: missing file gave $got"; fail=1; }
rm -rf "$tmp"

# The sensitive list must match live-check's copy.
D="$(dirname "$G")/../live-check/decide.sh"
a=$(grep -E "^sensitive='" "$G"); b=$(grep -E "^sensitive='" "$D")
[ -n "$a" ] && [ "$a" = "$b" ] && echo "ok   sensitive list matches live-check" || { echo "FAIL sensitive list differs from actions/live-check/decide.sh"; fail=1; }

exit $fail
