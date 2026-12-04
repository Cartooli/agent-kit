#!/usr/bin/env bash
# proof-gate core: decides whether an agent PR may reach merge (checkpoint 2 of the
# verification-checkpoint spec). Pure function of its inputs (no network), so
# tests/test_proof_gate.sh can run it. Prints one JSON verdict on stdout.
#
# Inputs (env):
#   PR_NUMBER          the PR number (digits)
#   HEAD_SHA           the PR's head commit SHA
#   PR_BODY            PR body (markdown)
#   PR_FILES           JSON array: [{"filename","status","previous_filename","patch"}]
#   PR_MERGEABLE       true | false | unknown (GitHub's `mergeable`, after its retries)
#   CI_NEEDS           JSON of the calling job's `needs` context: {"test":{"result":"success"}}
#   PR_COMMENTS        JSON array of non-bot conversation comments [{"body","created_at"}]
#   PR_BODY_EDITED_AT  when the body was last edited (ISO 8601 UTC)
#   PRIOR_STATE        JSON state from this gate's last comment, or empty:
#                      {"rounds":N,"last_key":"sha:bodyhash","last_problems":N,"stalls":N}
#   RUN_URL            this CI run's URL (copied into the proof)
#   GATE_REF           where this gate's code came from (base SHA or action ref)
# Exit 0 = pass, 1 = held, 3 = bad input. Any exit other than 0 must hold the PR.
#
# Checks, in order (all four must be true):
#   1. ci         every job in CI_NEEDS finished with result "success". No needs = held.
#   2. conflicts  PR_MERGEABLE is "true". "false" or "unknown" = held (fail closed).
#   3. proof      the body has at least one ```proof block, and every such block names
#                 claim:, ran:, input: and observed: with real values. An observed value that
#                 says the check was not run (not run, skipped, unverified, could not, ...)
#                 does not count. One block per claim.
#   4. sensitive  no changed path (or old name of a renamed path) is on the sensitive list, and
#                 no added line deletes data (DROP TABLE/COLUMN, TRUNCATE, DELETE FROM,
#                 .deleteMany() outside docs and tests). Sensitive PRs never pass on their own.
# Rounds: each held run on a new head SHA or body is one round. After 5 rounds, or 2 rounds in a
# row with no drop in the problem count, the PR stays held ("round cap") until the owner.
# Override (owner only, by naming the PR number): a ticked "- [x] Owner go-ahead to merge" box
# under "## Needed from the owner", plus a non-bot comment that says "owner", carries a date,
# quotes the owner's words and names "#<this PR>", with the box ticked after that comment. It
# clears proof, sensitive and the round cap. It never clears red CI or merge conflicts.
set -u
GATE_VERSION="proof-gate 1.0.0"

command -v jq >/dev/null 2>&1 || { echo "::error::proof-gate needs jq" >&2; exit 3; }
command -v sha256sum >/dev/null 2>&1 || { echo "::error::proof-gate needs sha256sum" >&2; exit 3; }

bad() { echo "::error::$1" >&2; exit 3; }
pr=${PR_NUMBER-}; [[ "$pr" =~ ^[0-9]+$ ]] || bad "PR_NUMBER is not a number"
head=${HEAD_SHA-}; [[ "$head" =~ ^[0-9a-f]{7,40}$ ]] || bad "HEAD_SHA is not a commit SHA"
# Large JSON goes through files, not argv (a PR's patches can pass the 128 KB argument limit).
# PR_FILES_FILE / PR_COMMENTS_FILE name files holding the same JSON as PR_FILES / PR_COMMENTS.
tmp=$(mktemp -d) || bad "no temp dir"
trap 'rm -rf "$tmp"' EXIT
if [ -n "${PR_FILES_FILE:-}" ]; then cat "$PR_FILES_FILE" > "$tmp/files" 2>/dev/null || bad "PR_FILES_FILE unreadable"
else printf '%s' "${PR_FILES:-}" > "$tmp/files"; fi
jq -e 'type == "array"' "$tmp/files" >/dev/null 2>&1 || bad "PR_FILES is not a JSON array"
if [ -n "${PR_COMMENTS_FILE:-}" ]; then cat "$PR_COMMENTS_FILE" > "$tmp/comments" 2>/dev/null || bad "PR_COMMENTS_FILE unreadable"
else printf '%s' "${PR_COMMENTS:-[]}" > "$tmp/comments"; fi
jq -e 'type == "array"' "$tmp/comments" >/dev/null 2>&1 || bad "PR_COMMENTS is not a JSON array"
needs=${CI_NEEDS:-}; [ -z "$needs" ] && needs='{}'
printf '%s' "$needs" > "$tmp/needs"
jq -e 'type == "object"' "$tmp/needs" >/dev/null 2>&1 || bad "CI_NEEDS is not a JSON object"
printf '%s' "${PRIOR_STATE:-}" > "$tmp/prior"
jq -e 'type == "object"' "$tmp/prior" >/dev/null 2>&1 || printf '{}' > "$tmp/prior"
mergeable=$(printf '%s' "${PR_MERGEABLE:-unknown}" | tr '[:upper:]' '[:lower:]')

body=$(printf '%s' "${PR_BODY-}" | tr -d '\r')
body_hash=$(printf '%s' "$body" | sha256sum | cut -c1-16)

# Same list as actions/merge-gate/gate.sh (tests/test_proof_gate.sh checks it), plus the
# checkpoint's extras below.
sensitive='(^|/)(migrations?|drizzle|prisma)/|\.sql$|(^|/)\.env|(^|/)(auth|stripe|billing|payments?|webhooks?|coppa|legal)([/._-]|$)|(^|/)(auth|middleware|proxy)\.(ts|js|mjs)$|(^|/)(terms|privacy)([/._-]|$)'
# Extras: secrets, gate exception files, and the gates themselves.
extra='(^|/)secrets?([/._-]|$)|(^|/)verification/exceptions\.json$|(^|/)actions/(merge-gate|proof-gate)/|(^|/)\.github/workflows/(merge-gate|proof-gate)\.ya?ml$'
# Docs and tests are skipped for the delete scan: docs describe deletes, and test teardown
# (deleteMany in a fixture) runs against a test database, not live data.
nodelscan='\.(md|mdx|txt|rst)$|(^|/)(tests?|__tests__|spec|fixtures?)/|\.(test|spec)\.[a-z]+$'
deletes='^\+(?!\+\+).*(\bDROP\s+(TABLE|COLUMN|DATABASE|SCHEMA)\b|\bTRUNCATE\s+|\bDELETE\s+FROM\b|\.deleteMany\s*\()'

out=$(printf '%s' "$body" | jq -R -s \
  --arg version "$GATE_VERSION" --arg ref "${GATE_REF-}" --arg run "${RUN_URL-}" \
  --argjson pr "$pr" --arg head "$head" --arg bodyhash "$body_hash" \
  --slurpfile F "$tmp/files" --slurpfile N "$tmp/needs" --slurpfile C "$tmp/comments" \
  --slurpfile P "$tmp/prior" --arg mergeable "$mergeable" --arg edited "${PR_BODY_EDITED_AT-}" \
  --arg sens "$sensitive" --arg extra "$extra" --arg del "$deletes" --arg nodel "$nodelscan" '
  $F[0] as $files | $N[0] as $needs | $C[0] as $comments | $P[0] as $prior
  | def placeholder: test("^\\s*(<[^>]*>|todo|tbd|n/?a|none|\\.\\.\\.|-|\\?)?\\s*$"; "i");
  def unproven: test("^\\s*(not\\s+run|not\\s+verified|unverified|skipped|could\\s*n.?o?t|did\\s*n.?o?t\\s+run|pending)"; "i");

  (. | gsub("<!--[\\s\\S]*?-->"; "")) as $body

  # 1. CI
  | ($needs | to_entries) as $jobs
  | ($jobs | map(select(.value.result != "success")) | map("\(.key)=\(.value.result // "missing")")) as $ci_bad
  | { ok: (($jobs | length) > 0 and ($ci_bad | length) == 0),
      observed: (if ($jobs | length) == 0 then "no CI jobs were passed to the gate"
                 else ($jobs | map("\(.key)=\(.value.result)") | join(", ")) end) } as $ci

  # 2. conflicts
  | { ok: ($mergeable == "true"),
      observed: ("mergeable=" + $mergeable) } as $conflicts

  # 3. proof blocks
  | [ $body | scan("```[ \\t]*proof[^\\n]*\\n([\\s\\S]*?)\\n[ \\t]*```") | .[0] ] as $raw
  | [ $raw | to_entries[] | .key as $i | .value
      | (split("\n") | reduce .[] as $l ({cur: null, kv: {}};
          if ($l | test("^\\s*(claim|ran|input|observed)\\s*:"; "i")) then
            ($l | capture("^\\s*(?<k>[A-Za-z]+)\\s*:\\s*(?<v>.*)$")) as $m
            | .cur = ($m.k | ascii_downcase) | .kv[.cur] = $m.v
          elif .cur == "observed" then .kv.observed += ("\n" + $l)
          else . end) | .kv) as $kv
      | ([ "claim", "ran", "input", "observed" ]
          | map(select((($kv[.] // "") | placeholder))) | map("missing " + .)) as $miss
      | ($miss + (if ((($kv.observed // "") | placeholder | not) and (($kv.observed // "") | unproven))
                  then ["observed says it was not run"] else [] end)) as $probs
      | { block: ($i + 1), claim: (($kv.claim // "") | .[0:120]),
          ran: (($kv.ran // "") | .[0:200]), input: (($kv.input // "") | .[0:200]),
          observed: (($kv.observed // "") | .[0:400]), problems: $probs } ] as $blocks
  | ($blocks | map(select((.problems | length) > 0)
      | "block \(.block)\(if .claim != "" then " (\(.claim | .[0:60]))" else "" end): \(.problems | join(", "))")) as $proof_probs
  | { ok: (($blocks | length) > 0 and ($proof_probs | length) == 0),
      blocks: ($blocks | length),
      valid: ($blocks | map(select((.problems | length) == 0)) | length),
      observed: (if ($blocks | length) == 0 then "no proof block in the PR body"
                 else "\($blocks | map(select((.problems | length) == 0)) | length) of \($blocks | length) proof blocks complete" end),
      problems: $proof_probs, details: $blocks } as $proof

  # 4. sensitive
  | [ $files[] | (.filename, (.previous_filename // empty)) | select(type == "string")
      | select(test($sens; "i") or test($extra; "i")) ] | unique as $path_hits
  | [ $files[] | select((.filename | test($nodel; "i")) | not)
      | select((.patch // "") | split("\n") | any(test($del; "i"))) | .filename ] | unique as $del_hits
  | { ok: (($path_hits | length) == 0 and ($del_hits | length) == 0),
      observed: (if ($path_hits | length) == 0 and ($del_hits | length) == 0 then "no sensitive paths, no data deletes in \($files | length) files"
                 else ([ ($path_hits | if length > 0 then "sensitive paths: " + (.[0:5] | join(", ")) else empty end),
                         ($del_hits | if length > 0 then "deletes data: " + (.[0:5] | join(", ")) else empty end) ] | join("; ")) end),
      paths: $path_hits, deletes: $del_hits } as $sensitive

  # Owner override: ticked go-ahead box, plus a dated owner quote naming #PR, box ticked after it.
  | ($body | split("\n") | reduce .[] as $l ({sec: "", go: false};
      ($l | ascii_downcase) as $ll
      | if ($ll | test("^\\s*#{1,3}\\s")) then .sec = (if ($ll | test("^\\s*#+\\s+needed from the owner")) then "needed" else "" end)
        elif .sec == "needed" and ($ll | test("^\\s*[-*+]\\s+\\[x\\]\\s+owner go-ahead")) then .go = true
        else . end) | .go) as $box
  | ([ $comments[] | select((.body // "") as $b
        | ($b | test("\\bowner\\b"; "i"))
        and ($b | test("\\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\\.? +[0-9]{1,2},? +20[0-9]{2}\\b|\\b20[0-9]{2}-[0-9]{2}-[0-9]{2}\\b"; "i"))
        and ($b | test("\"[^\"\\n]{2,}\"|\u201c[^\u201d\\n]{2,}\u201d|(^|\\n) {0,3}> *[^ \\n]"))
        and ($b | test("#" + ($pr | tostring) + "(?![0-9])")))
      | .created_at // "" ] | sort | first // "") as $quote_at
  | ($box and $quote_at != "" and $edited != "" and ($edited >= $quote_at)) as $override
  | { present: $override, box_ticked: $box, owner_quote_at: (if $quote_at == "" then null else $quote_at end) } as $ov

  # Rounds and the cap.
  | ([ (if $ci.ok then empty else 1 end), (if $conflicts.ok then empty else 1 end),
       (if $sensitive.ok then empty else ($sensitive.paths + $sensitive.deletes | length) end),
       (if $proof.ok then empty else ([($proof.problems | length), 1] | max) end) ] | add // 0) as $problems
  | ($head + ":" + $bodyhash) as $key
  | (($prior.rounds // 0) | tonumber? // 0) as $p_rounds
  | (($prior.stalls // 0) | tonumber? // 0) as $p_stalls
  | ($problems > 0 and ($prior.last_key // "") != $key) as $new_round
  | (if $new_round then $p_rounds + 1 else $p_rounds end) as $rounds
  | (if $new_round and $p_rounds > 0 and $problems >= (($prior.last_problems // 0) | tonumber? // 0) then $p_stalls + 1
     elif $new_round then 0 else $p_stalls end) as $stalls
  | (($rounds >= 5) or ($stalls >= 2) or (($prior.capped // false) == true)) as $capped
  | (if $rounds >= 5 then "5 held rounds" elif $stalls >= 2 then "2 rounds in a row with no improvement"
     elif ($prior.capped // false) then "cap reached earlier" else null end) as $cap_reason

  # Verdict.
  | ([ (if $ci.ok then empty else "ci" end), (if $conflicts.ok then empty else "conflicts" end),
       (if $proof.ok or $override then empty else "proof" end),
       (if $sensitive.ok or $override then empty else "sensitive" end),
       (if $capped and ($override | not) then "round cap" else empty end) ]) as $failed
  | { schema: "proof-gate/1", version: $version, gate_ref: $ref, pr: $pr, head_sha: $head,
      body_sha256_16: $bodyhash, run_url: $run,
      verdict: (if ($failed | length) == 0 then "pass" else "held" end),
      failed: $failed,
      checks: { ci: $ci, conflicts: $conflicts, proof: $proof, sensitive: $sensitive },
      override: $ov,
      rounds: { count: $rounds, stalls: $stalls, capped: $capped, cap_reason: $cap_reason, problems: $problems },
      state: { rounds: $rounds, last_key: (if $problems > 0 then $key else ($prior.last_key // "") end),
               last_problems: $problems, stalls: $stalls, capped: $capped } }
')
rc=$?
[ $rc -eq 0 ] && [ -n "$out" ] || { echo "::error::proof-gate could not evaluate the PR (jq exit $rc)" >&2; exit 3; }
printf '%s\n' "$out"
verdict=$(printf '%s' "$out" | jq -r '.verdict' 2>/dev/null)
case "$verdict" in
  pass) exit 0 ;;
  held) exit 1 ;;
  *) echo "::error::proof-gate produced no verdict" >&2; exit 3 ;;
esac
