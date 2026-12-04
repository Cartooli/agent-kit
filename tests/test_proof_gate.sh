#!/usr/bin/env bash
# Runs actions/proof-gate/proof.sh against known PR shapes. Exit non-zero if any expectation fails.
G="$(cd "$(dirname "$0")/.." && pwd)/actions/proof-gate/proof.sh"
fail=0
NL=$'\n'; F='```'
SHA=0123456789abcdef0123456789abcdef01234567
GOOD="${F}proof${NL}claim: the parser rejects empty input${NL}ran: bash tests/test_parse.sh${NL}input: commit 0123456${NL}observed: 14 ok, 0 FAIL${NL}${F}"
OK_FILES='[{"filename":"src/format.js","status":"modified","patch":"@@ -1 +1 @@\n-a\n+b"}]'
OK_NEEDS='{"test":{"result":"success","outputs":{}}}'
OWNER_Q='[{"body":"owner, Dec 4, 2026, 9:00 AM ET, eval-loops: \"yes, merge #7\"","created_at":"2026-12-04T14:00:00Z"}]'
# t WANT NAME BODY [FILES] [MERGEABLE] [NEEDS]   (env: C comments, E body edited at, S prior state, SH head sha)
t(){ want=$1 name=$2
  out=$(PR_NUMBER=7 HEAD_SHA=${SH:-$SHA} PR_BODY=$3 PR_FILES=${4:-$OK_FILES} PR_MERGEABLE=${5:-true} \
    CI_NEEDS=${6-$OK_NEEDS} PR_COMMENTS=${C:-[]} PR_BODY_EDITED_AT=${E-} PRIOR_STATE=${S-} "$G" 2>/dev/null); rc=$?
  got=$([ $rc -eq 0 ] && echo pass || { [ $rc -eq 1 ] && echo held || echo "error($rc)"; })
  [ "$got" = "$want" ] && echo "ok   $want  $name" || { echo "FAIL want=$want got=$got  $name"; fail=1; }; }

t pass "clean PR with one complete proof block"   "## How I verified${NL}${GOOD}"
t held "no proof block"                            "## How I verified${NL}Ran the tests, all green."
t held "plain code fence is not a proof block"     "${F}${NL}\$ npm test${NL}ok${NL}${F}"
t held "proof block missing input"                 "${F}proof${NL}claim: x${NL}ran: npm test${NL}observed: ok${NL}${F}"
t held "proof block with placeholder observed"     "${F}proof${NL}claim: x${NL}ran: npm test${NL}input: abc1234${NL}observed: <output>${NL}${F}"
t held "observed says not run"                     "${F}proof${NL}claim: x${NL}ran: npm test${NL}input: abc1234${NL}observed: not run, no DB here${NL}${F}"
t held "observed says could not"                   "${F}proof${NL}claim: x${NL}ran: npm test${NL}input: abc1234${NL}observed: couldn't reach staging${NL}${F}"
t pass "multi-line observed"                       "${F}proof${NL}claim: x${NL}ran: npm test${NL}input: abc1234${NL}observed:${NL}  Tests: 3 passed${NL}  Time: 1s${NL}${F}"
t pass "live check proof"                          "${F}proof${NL}claim: /api/ready returns 200${NL}ran: curl -s -o /dev/null -w '%{http_code}' https://example.test/api/ready${NL}input: preview https://example-preview.test${NL}observed: 200${NL}${F}"
t held "one of two blocks incomplete"              "${GOOD}${NL}${F}proof${NL}claim: y${NL}ran: npm run build${NL}${F}"
t pass "two complete blocks"                       "${GOOD}${NL}${GOOD}"
t held "proof block inside an HTML comment"        "<!-- ${GOOD} -->"
t held "keys are case-insensitive, still need all" "${F}proof${NL}Claim: x${NL}RAN: y${NL}${F}"
t pass "CRLF body"                                 "$(printf '%s' "$GOOD" | sed 's/$/\r/')"
t held "CI job failed"                             "$GOOD" "$OK_FILES" true '{"test":{"result":"failure"}}'
t held "CI job cancelled"                          "$GOOD" "$OK_FILES" true '{"test":{"result":"success"},"lint":{"result":"cancelled"}}'
t held "no CI needs passed (fail closed)"          "$GOOD" "$OK_FILES" true '{}'
t held "merge conflict"                            "$GOOD" "$OK_FILES" false
t held "mergeable unknown (fail closed)"           "$GOOD" "$OK_FILES" unknown
t held "sensitive: stripe path"                    "$GOOD" '[{"filename":"src/payments/stripe.ts","status":"modified"}]'
t held "sensitive: migration"                      "$GOOD" '[{"filename":"db/migrations/002_add.sql","status":"added"}]'
t held "sensitive: renamed out of auth"            "$GOOD" '[{"filename":"src/login.ts","previous_filename":"src/auth/login.ts","status":"renamed"}]'
t held "sensitive: env file"                       "$GOOD" '[{"filename":".env.production","status":"modified"}]'
t held "sensitive: gate exceptions file"           "$GOOD" '[{"filename":"frontend/content/verification/exceptions.json","status":"modified"}]'
t held "sensitive: the gate itself"                "$GOOD" '[{"filename":"actions/proof-gate/proof.sh","status":"modified"}]'
t held "sensitive: secrets dir"                    "$GOOD" '[{"filename":"config/secrets/keys.yml","status":"modified"}]'
t held "deletes data: DELETE FROM added"           "$GOOD" '[{"filename":"scripts/cleanup.ts","status":"modified","patch":"@@ -1 +1 @@\n+await db.execute(\"DELETE FROM users WHERE x\")"}]'
t held "deletes data: deleteMany added"            "$GOOD" '[{"filename":"src/jobs/purge.ts","status":"added","patch":"+await prisma.user.deleteMany({})"}]'
t pass "removed DELETE FROM line is not a delete"  "$GOOD" '[{"filename":"scripts/cleanup.ts","status":"modified","patch":"-DELETE FROM users"}]'
t pass "delete text in docs is not a delete"      "$GOOD" '[{"filename":"docs/runbook.md","status":"modified","patch":"+Never run DELETE FROM users by hand."}]'
t pass "deleteMany in test teardown is not a delete" "$GOOD" '[{"filename":"src/users.test.ts","status":"modified","patch":"+afterEach(() => prisma.user.deleteMany())"}]'
t pass "word inside a name is not sensitive"       "$GOOD" '[{"filename":"src/authorize-ui-copy.md","status":"modified"}]'
t error\(3\) "bad files JSON"                      "$GOOD" 'not json'

# Owner override: box ticked after a dated quote that names this PR.
OVB="${NL}## Needed from the owner${NL}- [x] Owner go-ahead to merge (touches payments)"
STRIPE='[{"filename":"src/payments/stripe.ts","status":"modified"}]'
C=$OWNER_Q E=2026-12-04T14:05:00Z t pass "override: sensitive with box after quote"  "${GOOD}${OVB}" "$STRIPE"
C=$OWNER_Q E=2026-12-04T13:55:00Z t held "override: box ticked before the quote"       "${GOOD}${OVB}" "$STRIPE"
C=$OWNER_Q E=2026-12-04T14:05:00Z t held "override: no box"                            "$GOOD" "$STRIPE"
C='[{"body":"owner, Dec 4, 2026: \"yes, merge #71\"","created_at":"2026-12-04T14:00:00Z"}]' E=2026-12-04T14:05:00Z \
  t held "override: quote names another PR"  "${GOOD}${OVB}" "$STRIPE"
C='[{"body":"owner says \"yes, merge #7\"","created_at":"2026-12-04T14:00:00Z"}]' E=2026-12-04T14:05:00Z \
  t held "override: quote has no date"       "${GOOD}${OVB}" "$STRIPE"
C=$OWNER_Q E=2026-12-04T14:05:00Z t pass "override: clears a missing proof block"     "## How I verified${NL}docs only${OVB}"
C=$OWNER_Q E=2026-12-04T14:05:00Z t held "override never clears red CI"               "${GOOD}${OVB}" "$OK_FILES" true '{"test":{"result":"failure"}}'
C=$OWNER_Q E=2026-12-04T14:05:00Z t held "override never clears conflicts"            "${GOOD}${OVB}" "$OK_FILES" false

# Rounds and the cap (prior state comes from the gate's last comment).
S='{"rounds":4,"last_key":"old:old","last_problems":3,"stalls":0}' t held "round 5 with a problem hits the cap" "no proof"
out=$(PR_NUMBER=7 HEAD_SHA=$SHA PR_BODY="no proof" PR_FILES="$OK_FILES" PR_MERGEABLE=true CI_NEEDS="$OK_NEEDS" \
  PRIOR_STATE='{"rounds":4,"last_key":"old:old","last_problems":3,"stalls":0}' "$G" 2>/dev/null)
[ "$(printf '%s' "$out" | jq -r '.rounds.capped')" = true ] && echo "ok   capped  round 5 sets capped" || { echo "FAIL round 5 did not set capped"; fail=1; }
out=$(PR_NUMBER=7 HEAD_SHA=$SHA PR_BODY="no proof" PR_FILES="$OK_FILES" PR_MERGEABLE=true CI_NEEDS="$OK_NEEDS" \
  PRIOR_STATE='{"rounds":2,"last_key":"old:old","last_problems":1,"stalls":1}' "$G" 2>/dev/null)
[ "$(printf '%s' "$out" | jq -r '.rounds.cap_reason')" = "2 rounds in a row with no improvement" ] && echo "ok   capped  2 stalled rounds" || { echo "FAIL 2 stalled rounds not capped"; fail=1; }
out=$(PR_NUMBER=7 HEAD_SHA=$SHA PR_BODY="no proof" PR_FILES="$OK_FILES" PR_MERGEABLE=true CI_NEEDS="$OK_NEEDS" \
  PRIOR_STATE='{"rounds":2,"last_key":"old:old","last_problems":4,"stalls":1}' "$G" 2>/dev/null)
[ "$(printf '%s' "$out" | jq -r '.rounds.capped')" = false ] && echo "ok   held    improvement resets the stall count" || { echo "FAIL improvement still capped"; fail=1; }
S='{"rounds":5,"last_key":"x:y","last_problems":1,"stalls":0,"capped":true}' t held "capped PR stays held even when clean" "$GOOD"
S='{"rounds":5,"last_key":"x:y","last_problems":1,"stalls":0,"capped":true}' C=$OWNER_Q E=2026-12-04T14:05:00Z \
  t pass "owner override clears the round cap" "${GOOD}${OVB}"
# The same head and body re-run is not a new round.
out=$(PR_NUMBER=7 HEAD_SHA=$SHA PR_BODY="no proof" PR_FILES="$OK_FILES" PR_MERGEABLE=true CI_NEEDS="$OK_NEEDS" \
  PRIOR_STATE='{"rounds":1,"last_key":"old:old","last_problems":1,"stalls":0}' "$G" 2>/dev/null)
out2=$(PR_NUMBER=7 HEAD_SHA=$SHA PR_BODY="no proof" PR_FILES="$OK_FILES" PR_MERGEABLE=true CI_NEEDS="$OK_NEEDS" \
  PRIOR_STATE="$(printf '%s' "$out" | jq -c '.state')" "$G" 2>/dev/null)
[ "$(printf '%s' "$out2" | jq -r '.rounds.count')" = "$(printf '%s' "$out" | jq -r '.rounds.count')" ] && echo "ok   held    re-run of same head and body is not a new round" || { echo "FAIL re-run counted as a round"; fail=1; }

# The JSON proof names input, check and observed value.
out=$(PR_NUMBER=7 HEAD_SHA=$SHA PR_BODY="$GOOD" PR_FILES="$OK_FILES" PR_MERGEABLE=true CI_NEEDS="$OK_NEEDS" RUN_URL=https://ci.example/run/1 "$G")
printf '%s' "$out" | jq -e --arg s "$SHA" '.head_sha == $s and .run_url != "" and .version != "" and .checks.proof.details[0].observed == "14 ok, 0 FAIL"' >/dev/null \
  && echo "ok   proof   JSON carries head SHA, run URL, version and observed value" || { echo "FAIL JSON proof fields"; fail=1; }

# The base sensitive list must match merge-gate's copy.
M="$(dirname "$G")/../merge-gate/gate.sh"
a=$(grep -E "^sensitive='" "$G"); b=$(grep -E "^sensitive='" "$M")
[ -n "$a" ] && [ "$a" = "$b" ] && echo "ok   sensitive list matches merge-gate" || { echo "FAIL sensitive list differs from actions/merge-gate/gate.sh"; fail=1; }

exit $fail
