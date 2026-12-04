#!/usr/bin/env bash
# proof-gate runner: reads the PR fresh from the API, runs proof.sh, writes the JSON proof,
# sets or clears the `held` label and keeps one gate comment on the PR up to date.
# Env: GH_TOKEN, REPO (owner/name), PR_NUMBER, CI_NEEDS (toJSON(needs)), RUN_URL, GATE_REF,
#      HELD_LABEL (default held), OUT_DIR (default $RUNNER_TEMP or /tmp).
# Exit 0 only when proof.sh says pass. Any failure to read the PR or to decide exits 1, so the
# check fails closed. Labels and the comment are best effort: a failure there is a warning and
# never turns a held PR into a pass.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
: "${REPO:?REPO is required}" "${PR_NUMBER:?PR_NUMBER is required (pull_request events only)}"
label=${HELD_LABEL:-held}
out_dir=${OUT_DIR:-${RUNNER_TEMP:-/tmp}}
mkdir -p "$out_dir"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
marker='<!-- proof-gate -->'

# Read the PR fresh rather than trusting the event payload. mergeable is computed lazily: retry.
mergeable=unknown
for i in 1 2 3 4 5 6; do
  gh api "repos/$REPO/pulls/$PR_NUMBER" > "$work/pr.json"
  m=$(jq -r 'if .mergeable == null then "unknown" else (.mergeable | tostring) end' "$work/pr.json")
  if [ "$m" != unknown ]; then mergeable=$m; break; fi
  sleep 5
done
export PR_BODY HEAD_SHA PR_MERGEABLE PR_BODY_EDITED_AT PRIOR_STATE PR_FILES_FILE PR_COMMENTS_FILE
PR_BODY=$(jq -r '.body // ""' "$work/pr.json")
HEAD_SHA=$(jq -r '.head.sha' "$work/pr.json")
PR_MERGEABLE=$mergeable

gh api --paginate "repos/$REPO/pulls/$PR_NUMBER/files?per_page=100" \
  --jq '.[] | {filename, status, previous_filename, patch}' | jq -s -c '.' > "$work/files.json"
PR_FILES_FILE="$work/files.json"

gh api --paginate "repos/$REPO/issues/$PR_NUMBER/comments?per_page=100" \
  --jq '.[] | {id, login: .user.login, type: .user.type, body: (.body // ""), created_at}' | jq -s -c '.' > "$work/all-comments.json"
jq -c '[.[] | select(.type != "Bot") | {body, created_at}]' "$work/all-comments.json" > "$work/comments.json"
PR_COMMENTS_FILE="$work/comments.json"
gate_comment=$(jq -r --arg m "$marker" '[.[] | select(.login == "github-actions[bot]" and (.body | contains($m)))] | last | .id // empty' "$work/all-comments.json")
PRIOR_STATE=""
if [ -n "$gate_comment" ]; then
  PRIOR_STATE=$(jq -r --arg id "$gate_comment" '.[] | select((.id | tostring) == $id) | .body' "$work/all-comments.json" \
    | sed -n 's/^<!-- proof-gate-state: \(.*\) -->$/\1/p' | head -1)
fi

PR_BODY_EDITED_AT=$(gh api graphql -F owner="${REPO%%/*}" -F name="${REPO#*/}" -F number="$PR_NUMBER" \
  -f query='query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){pullRequest(number:$number){lastEditedAt createdAt}}}' \
  --jq '.data.repository.pullRequest | (.lastEditedAt // .createdAt)')

set +e
bash "$here/proof.sh" > "$work/verdict.json" 2> "$work/proof.err"
rc=$?
set -e
cat "$work/proof.err" >&2 || true
if [ $rc -ne 0 ] && [ $rc -ne 1 ]; then
  echo "::error::proof-gate could not decide (exit $rc); the PR stays held"
  exit 1
fi
jq -e '.verdict == "pass" or .verdict == "held"' "$work/verdict.json" >/dev/null || { echo "::error::proof-gate wrote no verdict; the PR stays held"; exit 1; }
proof_file="$out_dir/proof-gate-pr$PR_NUMBER-$(jq -r '.head_sha[0:12]' "$work/verdict.json").json"
cp "$work/verdict.json" "$proof_file"
verdict=$(jq -r '.verdict' "$work/verdict.json")
echo "proof file: $proof_file"
jq '{verdict, failed, ci: .checks.ci.observed, conflicts: .checks.conflicts.observed, proof: .checks.proof.observed, sensitive: .checks.sensitive.observed, rounds}' "$work/verdict.json"

# A readable summary, used for the job summary and the PR comment.
jq -r '
  def mark(ok): if ok then "pass" else "**held**" end;
  "### proof-gate: \(if .verdict == "pass" then "pass" else "held (" + (.failed | join(", ")) + ")" end)",
  "",
  "| Check | Result | Observed |", "|---|---|---|",
  "| CI green | \(mark(.checks.ci.ok)) | \(.checks.ci.observed) |",
  "| No merge conflicts | \(mark(.checks.conflicts.ok)) | \(.checks.conflicts.observed) |",
  "| Proof block per claim | \(mark(.checks.proof.ok or .override.present)) | \(.checks.proof.observed)\(if (.checks.proof.problems | length) > 0 then ": " + (.checks.proof.problems | join("; ")) else "" end) |",
  "| No sensitive paths | \(mark(.checks.sensitive.ok or .override.present)) | \(.checks.sensitive.observed) |",
  "",
  "Round \(.rounds.count) of 5\(if .rounds.capped then ". **Round cap reached (" + .rounds.cap_reason + "): stop, report and wait for the owner.**" else "" end)\(if .override.present then " Owner override present for this PR." else "" end)",
  "",
  "Head `\(.head_sha)` · gate \(.version)\(if .gate_ref != "" then " @ `" + .gate_ref + "`" else "" end) · [CI run](\(.run_url))",
  (if .verdict == "held" then "\nTo clear: fix the failed checks, then push or re-run this job. Proof blocks look like:\n\n````\n```proof\nclaim: what this proves\nran: the command or live check\ninput: commit SHA, file or URL it ran on\nobserved: the real output or value\n```\n````\nSensitive paths clear only when the owner names this PR." else empty end)
' "$work/verdict.json" > "$work/summary.md"
[ -n "${GITHUB_STEP_SUMMARY:-}" ] && cat "$work/summary.md" >> "$GITHUB_STEP_SUMMARY"

# One comment per PR, updated in place: summary, hidden state, and the full JSON.
{
  echo "$marker"
  echo "<!-- proof-gate-state: $(jq -c '.state' "$work/verdict.json") -->"
  cat "$work/summary.md"
  echo
  echo "<details><summary>Proof JSON</summary>"
  echo
  echo '```json'
  jq 'del(.state)' "$work/verdict.json"
  echo '```'
  echo "</details>"
} > "$work/comment.md"
jq -n --rawfile b "$work/comment.md" '{body: $b}' > "$work/comment.json"
if [ -n "$gate_comment" ]; then
  gh api -X PATCH "repos/$REPO/issues/comments/$gate_comment" --input "$work/comment.json" >/dev/null \
    || echo "::warning::proof-gate could not update its PR comment"
else
  gh api -X POST "repos/$REPO/issues/$PR_NUMBER/comments" --input "$work/comment.json" >/dev/null \
    || echo "::warning::proof-gate could not post its PR comment"
fi

if [ "$verdict" = pass ]; then
  gh api -X DELETE "repos/$REPO/issues/$PR_NUMBER/labels/$label" >/dev/null 2>&1 || true
  echo "proof-gate: pass"
  exit 0
fi
jq -n --arg l "$label" '{labels: [$l]}' | gh api -X POST "repos/$REPO/issues/$PR_NUMBER/labels" --input - >/dev/null \
  || echo "::warning::proof-gate could not add the '$label' label"
echo "::error::proof-gate: held ($(jq -r '.failed | join(", ")' "$work/verdict.json")). See the PR comment for each observed value."
exit 1
